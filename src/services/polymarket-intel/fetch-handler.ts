import { formatUsdcFromAtomic, loadConfig, type AppConfig } from "./config.ts";
import { PolymarketIntelEngine } from "./engine/polymarket.ts";
import { buildMcpServerCard, createMcpHandler, MCP_PROTOCOL_VERSION } from "./mcp-handler.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import type { FetchLike, SearchMarketsQuery, TrendingFilterQuery, TrendingSortBy } from "./types.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  encodeBase64Json,
  PaymentReplayCache,
  ROUTE_DESCRIPTIONS,
  SERVICE_VERSION,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export type FetchHandlerEnv = Record<string, string | undefined>;

export interface CreateFetchHandlerOptions {
  config?: AppConfig;
  polymarket?: PolymarketIntelEngine;
  fetchFn?: FetchLike;
  replayCache?: PaymentReplayCache;
  startedAt?: number;
  mountPrefix?: string;
}

export const MAX_JSON_BODY_BYTES = 1_048_576;

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE, MCP-Protocol-Version"
};

const MODULE_STARTED_AT = Date.now();
const sharedReplayCache = new PaymentReplayCache();

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

function resolveRequestBaseUrl(request: Request, config: AppConfig): string {
  try {
    const reqUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const host = forwardedHost || request.headers.get("host")?.trim() || reqUrl.host;
    if (!host) return config.publicBaseUrl;
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const proto = forwardedProto || reqUrl.protocol.replace(/:$/, "") || "https";
    return `${proto}://${host}`;
  } catch {
    return config.publicBaseUrl;
  }
}

function parseNumParam(searchParams: URLSearchParams, key: string): number | undefined {
  const v = searchParams.get(key);
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function parseTrendingQuery(searchParams: URLSearchParams): TrendingFilterQuery {
  const rawSort = searchParams.get("sortBy")?.trim();
  const sortBy: TrendingSortBy | undefined =
    rawSort === "volume24h" || rawSort === "liquidity" || rawSort === "spread" || rawSort === "impliedEdge"
      ? rawSort
      : undefined;
  return {
    limit: parseNumParam(searchParams, "limit"),
    minLiquidity: parseNumParam(searchParams, "minLiquidity"),
    minVolume24h: parseNumParam(searchParams, "minVolume24h"),
    sortBy
  };
}

function parseSearchQuery(searchParams: URLSearchParams): SearchMarketsQuery {
  return {
    q: searchParams.get("q")?.trim() || undefined,
    limit: parseNumParam(searchParams, "limit"),
    minLiquidity: parseNumParam(searchParams, "minLiquidity")
  };
}

async function readBoundedTextBody(request: Request, maxBytes = MAX_JSON_BODY_BYTES): Promise<string> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new Error("Payload too large");
    }
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > maxBytes) {
    throw new Error("Payload too large");
  }
  return rawBody;
}

export function createFetchHandler(options: CreateFetchHandlerOptions = {}): (request: Request) => Promise<Response> {
  const config = options.config ?? loadConfig();
  const polymarket =
    options.polymarket ??
    new PolymarketIntelEngine({
      gammaApiBaseUrl: config.gammaApiBaseUrl,
      marketsCacheTtlMs: config.marketsCacheTtlMs,
      upstreamTimeoutMs: config.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const replayCache = options.replayCache ?? new PaymentReplayCache();
  const mcpHandler = createMcpHandler({
    config,
    polymarket,
    replayCache,
    fetchFn: options.fetchFn
  });
  const startedAt = options.startedAt ?? Date.now();
  const mountPrefix = (options.mountPrefix ?? "").replace(/\/+$/, "");

  return async (request: Request): Promise<Response> => {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const baseUrl = `${resolveRequestBaseUrl(request, config)}${mountPrefix}`;
      const url = new URL(request.url, baseUrl);
      const pathname = url.pathname;

      if (pathname === "/mcp") {
        if (request.method !== "POST") {
          return jsonResponse(405, { error: "Method Not Allowed", allowed: ["POST", "OPTIONS"] });
        }

        let rawBody: string;
        try {
          rawBody = await readBoundedTextBody(request);
        } catch (err) {
          const status = err instanceof Error && err.message === "Payload too large" ? 413 : 400;
          return jsonResponse(status, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: err instanceof Error ? err.message : "Failed to read body" }
          });
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          return jsonResponse(400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" }
          });
        }

        const rpcResponse = await mcpHandler.handlePayload(parsed, baseUrl);
        if (rpcResponse === null) {
          return new Response(null, {
            status: 202,
            headers: {
              ...CORS_HEADERS,
              "MCP-Protocol-Version": MCP_PROTOCOL_VERSION
            }
          });
        }

        return jsonResponse(200, rpcResponse, {
          "MCP-Protocol-Version": MCP_PROTOCOL_VERSION
        });
      }

      if (request.method !== "GET") {
        return jsonResponse(405, { error: "Method Not Allowed", allowed: ["GET", "OPTIONS"] });
      }

      if (pathname === "/") {
        return jsonResponse(200, {
          service: "x402-polymarket-intel",
          version: SERVICE_VERSION,
          description:
            "Real-time Polymarket prediction market probabilities, 24h volume, liquidity scores, and spread/arbitrage signals with $0.01 Base USDC x402 micropayments",
          endpoints: {
            health: "/health",
            x402Discovery: "/.well-known/x402",
            openApi: "/openapi.json",
            mcpServerCard: "/.well-known/mcp/server-card.json",
            mcpStreamableHttp: "/mcp",
            marketsPreviewFree: "/v1/markets/preview",
            marketsTrendingPaid: "/v1/markets/trending",
            marketsSearchPaid: "/v1/markets/search"
          },
          payment: {
            protocol: "x402",
            network: config.network,
            asset: config.asset,
            assetSymbol: config.assetSymbol,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/health") {
        return jsonResponse(200, {
          status: "ok",
          service: "x402-polymarket-intel",
          version: SERVICE_VERSION,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          cache: polymarket.getCacheStatus(),
          x402: {
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/.well-known/x402") {
        const doc = buildDiscoveryDocument(config, baseUrl);
        return jsonResponse(200, doc, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/openapi.json") {
        const spec = buildOpenApiDocument(config, baseUrl);
        return jsonResponse(200, spec, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/.well-known/mcp/server-card.json") {
        const card = buildMcpServerCard(config, baseUrl);
        return jsonResponse(200, card, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/v1/markets/preview") {
        const preview = await polymarket.getMarketsPreview();
        return jsonResponse(200, {
          ...preview,
          upgrade: {
            message: "Unlock filtered trending Polymarket markets with arbitrage signals and keyword search via $0.01 Base USDC x402 micropayments.",
            discovery: `${baseUrl}/.well-known/x402`,
            openapi: `${baseUrl}/openapi.json`,
            trendingEndpoint: `${baseUrl}/v1/markets/trending`,
            searchEndpoint: `${baseUrl}/v1/markets/search`,
            pricingUsdc: {
              trending: formatUsdcFromAtomic(config.priceTrendingAtomic),
              search: formatUsdcFromAtomic(config.priceSearchAtomic)
            }
          }
        });
      }

      if (pathname === "/v1/markets/trending" || pathname === "/v1/markets/search") {
        const isTrending = pathname === "/v1/markets/trending";
        const route = isTrending ? "trending" : "search";
        const priceAtomic = isTrending ? config.priceTrendingAtomic : config.priceSearchAtomic;
        const description = ROUTE_DESCRIPTIONS[route];

        const resourceUrl = `${baseUrl}${pathname}`;
        const requirements = buildPaymentRequirements(config, resourceUrl, priceAtomic, description);
        const extensions = { bazaar: buildBazaarExtension(route) };

        // Always check x402 payment FIRST so empty/unpaid probes receive standard x402 v2 HTTP 402
        const paymentHeader =
          request.headers.get("x-payment") ||
          request.headers.get("payment-signature") ||
          undefined;

        if (!paymentHeader) {
          const body402 = build402Body(requirements, "X-PAYMENT header is required", extensions);
          return jsonResponse(402, body402, {
            "PAYMENT-REQUIRED": encodeBase64Json(body402)
          });
        }

        const verification = await verifyAndSettlePayment(paymentHeader, requirements, config, {
          fetchFn: options.fetchFn,
          replayCache
        });

        if (!verification.ok) {
          const body = build402Body(requirements, verification.error || "Payment verification failed", extensions);
          return jsonResponse(verification.statusCode, body, {
            "PAYMENT-REQUIRED": encodeBase64Json(body)
          });
        }

        const receipt = {
          success: true,
          network: verification.network || config.network,
          payer: verification.payer,
          transaction: verification.txHash,
          settled: Boolean(verification.settled)
        };

        if (isTrending) {
          const filter = parseTrendingQuery(url.searchParams);
          const result = await polymarket.getTrendingMarkets(filter);
          return jsonResponse(
            200,
            {
              endpoint: pathname,
              filter,
              ...result,
              paymentReceipt: receipt
            },
            {
              "X-PAYMENT-RESPONSE": encodeBase64Json(receipt)
            }
          );
        }

        const searchQuery = parseSearchQuery(url.searchParams);
        const result = await polymarket.searchMarkets(searchQuery);
        return jsonResponse(
          200,
          {
            endpoint: pathname,
            ...result,
            paymentReceipt: receipt
          },
          {
            "X-PAYMENT-RESPONSE": encodeBase64Json(receipt)
          }
        );
      }

      return jsonResponse(404, {
        error: "Not Found",
        path: pathname,
        availableEndpoints: [
          "/",
          "/health",
          "/.well-known/x402",
          "/openapi.json",
          "/.well-known/mcp/server-card.json",
          "/mcp",
          "/v1/markets/preview",
          "/v1/markets/trending",
          "/v1/markets/search"
        ]
      });
    } catch (err) {
      return jsonResponse(500, {
        error: "Internal Server Error",
        message: err instanceof Error ? err.message : String(err)
      });
    }
  };
}

export async function handleFetchRequest(
  request: Request,
  env?: FetchHandlerEnv,
  options: CreateFetchHandlerOptions = {}
): Promise<Response> {
  const config = options.config ?? loadConfig(env);
  const replayCache = options.replayCache ?? sharedReplayCache;
  const handler = createFetchHandler({
    config,
    polymarket: options.polymarket,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt: options.startedAt ?? MODULE_STARTED_AT
  });
  return handler(request);
}
