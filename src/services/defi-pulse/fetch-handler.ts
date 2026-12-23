import { formatUsdcFromAtomic, loadConfig, type AppConfig } from "./config.ts";
import { DeFiPulseEngine } from "./engine/pulse.ts";
import { buildMcpServerCard, createMcpHandler, MCP_PROTOCOL_VERSION } from "./mcp-handler.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import type { FetchLike, YieldsFilterQuery } from "./types.ts";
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
  pulse?: DeFiPulseEngine;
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

function parseYieldsQuery(searchParams: URLSearchParams): YieldsFilterQuery {
  const parseNum = (key: string): number | undefined => {
    const v = searchParams.get(key);
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const stablecoinParam = searchParams.get("stablecoinOnly");
  const stablecoinOnly = stablecoinParam === "true" || stablecoinParam === "1" ? true : undefined;

  return {
    chain: searchParams.get("chain")?.trim() || undefined,
    stablecoinOnly,
    minTvlUsd: parseNum("minTvlUsd"),
    limit: parseNum("limit")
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
  const pulse =
    options.pulse ??
    new DeFiPulseEngine({
      rpcUrls: config.rpcUrls,
      yieldsCacheTtlMs: config.yieldsCacheTtlMs,
      pricesCacheTtlMs: config.pricesCacheTtlMs,
      upstreamTimeoutMs: config.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const replayCache = options.replayCache ?? new PaymentReplayCache();
  const mcpHandler = createMcpHandler({
    config,
    pulse,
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
          service: "x402-defi-pulse",
          version: SERVICE_VERSION,
          description: "Real-time DeFi yields, multi-chain token prices, and Ethereum/Base gas telemetry with $0.01 Base USDC x402 micropayments",
          endpoints: {
            health: "/health",
            x402Discovery: "/.well-known/x402",
            openApi: "/openapi.json",
            mcpServerCard: "/.well-known/mcp/server-card.json",
            mcpStreamableHttp: "/mcp",
            gasPreviewFree: "/v1/gas/preview",
            yieldsTopPaid: "/v1/yields/top",
            pricesPaid: "/v1/prices"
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
          service: "x402-defi-pulse",
          version: SERVICE_VERSION,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          cache: pulse.getCacheStatus(),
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

      if (pathname === "/v1/gas/preview") {
        const preview = await pulse.getGasPreview();
        return jsonResponse(200, {
          ...preview,
          upgrade: {
            message: "Unlock real-time DeFiLlama top yields and multi-chain token USD prices via $0.01 Base USDC x402 micropayments.",
            discovery: `${baseUrl}/.well-known/x402`,
            openapi: `${baseUrl}/openapi.json`,
            yieldsEndpoint: `${baseUrl}/v1/yields/top`,
            pricesEndpoint: `${baseUrl}/v1/prices`,
            pricingUsdc: {
              yieldsTop: formatUsdcFromAtomic(config.priceYieldsTopAtomic),
              prices: formatUsdcFromAtomic(config.pricePricesAtomic)
            },
            payTo: config.payTo,
            network: config.network,
            asset: config.asset
          }
        });
      }

      if (pathname === "/v1/yields/top" || pathname === "/v1/prices") {
        const isYields = pathname === "/v1/yields/top";
        const route = isYields ? "yields" : "prices";
        const priceAtomic = isYields ? config.priceYieldsTopAtomic : config.pricePricesAtomic;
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

        if (isYields) {
          const filter = parseYieldsQuery(url.searchParams);
          const result = await pulse.getTopYields(filter);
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

        const rawCoins = url.searchParams.get("coins") ?? undefined;
        const result = await pulse.getPrices(rawCoins);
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
          "/v1/gas/preview",
          "/v1/yields/top",
          "/v1/prices"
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
    pulse: options.pulse,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt: options.startedAt ?? MODULE_STARTED_AT
  });
  return handler(request);
}
