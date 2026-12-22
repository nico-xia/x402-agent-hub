import { formatUsdcFromAtomic, loadConfig, type AppConfig } from "./config.ts";
import {
  analyzeTokenRiskFull,
  analyzeTokenRiskPreview,
  validateRiskInput
} from "./engine/analyzer.ts";
import { listSupportedChains, SUPPORTED_CHAINS } from "./engine/chains.ts";
import { buildMcpServerCard, createMcpHandler, MCP_PROTOCOL_VERSION } from "./mcp-handler.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import type { FetchLike } from "./types.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  encodeBase64Json,
  FULL_RISK_DESCRIPTION,
  FULL_RISK_PATH,
  PaymentReplayCache,
  SERVICE_NAME,
  SERVICE_VERSION,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export type FetchHandlerEnv = Record<string, string | undefined>;

export interface CreateFetchHandlerOptions {
  config?: AppConfig;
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

async function readJsonBody(request: Request): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  let rawBody: string;
  try {
    rawBody = await readBoundedTextBody(request);
  } catch (err) {
    const status = err instanceof Error && err.message === "Payload too large" ? 413 : 400;
    return { ok: false, status, error: err instanceof Error ? err.message : "Failed to read body" };
  }
  try {
    return { ok: true, data: JSON.parse(rawBody) };
  } catch {
    return { ok: false, status: 400, error: "Malformed JSON request body" };
  }
}

export function createFetchHandler(options: CreateFetchHandlerOptions = {}): (request: Request) => Promise<Response> {
  const config = options.config ?? loadConfig();
  const replayCache = options.replayCache ?? new PaymentReplayCache();
  const mcpHandler = createMcpHandler({
    config,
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

      // Streamable HTTP MCP JSON-RPC 2.0 endpoint
      if (pathname === "/mcp") {
        if (request.method !== "POST") {
          return jsonResponse(405, { error: "Method Not Allowed", allowed: ["POST", "OPTIONS"] });
        }

        const bodyResult = await readJsonBody(request);
        if (!bodyResult.ok) {
          return jsonResponse(bodyResult.status, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: bodyResult.error }
          });
        }

        const rpcResponse = await mcpHandler.handlePayload(bodyResult.data, baseUrl);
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

      // Free risk preview endpoint
      if (pathname === "/v1/risk/preview") {
        if (request.method !== "POST") {
          return jsonResponse(405, { error: "Method Not Allowed", allowed: ["POST", "OPTIONS"] });
        }

        const bodyResult = await readJsonBody(request);
        if (!bodyResult.ok) {
          return jsonResponse(bodyResult.status, { error: bodyResult.error });
        }

        const validated = validateRiskInput(bodyResult.data);
        if (!validated.ok) {
          return jsonResponse(400, { error: validated.error });
        }

        try {
          const preview = await analyzeTokenRiskPreview(validated.value, config, { fetchFn: options.fetchFn });
          return jsonResponse(200, {
            ...preview,
            upgrade: {
              message: "Unlock complete EIP-1967 proxy inspection, bytecode selector/opcode breakdown, and actionable recommendations via x402 Base USDC micropayment.",
              discovery: `${baseUrl}/.well-known/x402`,
              openapi: `${baseUrl}/openapi.json`,
              fullRiskEndpoint: `${baseUrl}${FULL_RISK_PATH}`,
              priceUsdc: formatUsdcFromAtomic(config.priceRiskFullAtomic),
              payTo: config.payTo,
              network: config.network,
              asset: config.asset
            }
          });
        } catch (err) {
          return jsonResponse(502, {
            error: "Upstream EVM RPC request failed",
            message: err instanceof Error ? err.message : String(err)
          });
        }
      }

      // Paid full risk report endpoint ($0.03 Base USDC via x402)
      if (pathname === FULL_RISK_PATH) {
        if (request.method !== "POST") {
          return jsonResponse(405, { error: "Method Not Allowed", allowed: ["POST", "OPTIONS"] });
        }

        const resourceUrl = `${baseUrl}${FULL_RISK_PATH}`;
        const requirements = buildPaymentRequirements(
          config,
          resourceUrl,
          config.priceRiskFullAtomic,
          FULL_RISK_DESCRIPTION
        );
        const extensions = { bazaar: buildBazaarExtension() };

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

        // Validate request body before verifying/settling payment so callers are never charged for malformed payloads
        const bodyResult = await readJsonBody(request);
        if (!bodyResult.ok) {
          return jsonResponse(bodyResult.status, { error: bodyResult.error });
        }

        const validated = validateRiskInput(bodyResult.data);
        if (!validated.ok) {
          return jsonResponse(400, { error: validated.error });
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

        try {
          const report = await analyzeTokenRiskFull(validated.value, config, { fetchFn: options.fetchFn });
          const receipt = {
            success: true,
            network: verification.network || config.network,
            payer: verification.payer,
            transaction: verification.txHash,
            settled: Boolean(verification.settled)
          };

          return jsonResponse(
            200,
            {
              endpoint: FULL_RISK_PATH,
              ...report,
              paymentReceipt: receipt
            },
            {
              "X-PAYMENT-RESPONSE": encodeBase64Json(receipt)
            }
          );
        } catch (err) {
          return jsonResponse(502, {
            error: "Upstream EVM RPC request failed",
            message: err instanceof Error ? err.message : String(err)
          });
        }
      }

      if (request.method !== "GET") {
        return jsonResponse(405, { error: "Method Not Allowed", allowed: ["GET", "OPTIONS"] });
      }

      if (pathname === "/") {
        return jsonResponse(200, {
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          description: "KYC-free multi-chain EVM token & contract real-time RPC and bytecode risk analysis API and MCP server with x402 Base USDC micropayments",
          chainsCount: SUPPORTED_CHAINS.length,
          endpoints: {
            health: "/health",
            chains: "/v1/chains",
            x402Discovery: "/.well-known/x402",
            openApi: "/openapi.json",
            mcpServerCard: "/.well-known/mcp/server-card.json",
            mcpStreamableHttp: "/mcp",
            previewFree: "/v1/risk/preview",
            fullRiskPaid: FULL_RISK_PATH
          },
          payment: {
            protocol: "x402",
            network: config.network,
            asset: config.asset,
            assetSymbol: config.assetSymbol,
            payTo: config.payTo,
            priceAtomic: config.priceRiskFullAtomic,
            priceUsdc: formatUsdcFromAtomic(config.priceRiskFullAtomic),
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/health") {
        return jsonResponse(200, {
          status: "ok",
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          chainsCount: SUPPORTED_CHAINS.length,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          x402: {
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            priceAtomic: config.priceRiskFullAtomic,
            priceUsdc: formatUsdcFromAtomic(config.priceRiskFullAtomic),
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/v1/chains") {
        const chains = listSupportedChains(config);
        return jsonResponse(200, { count: chains.length, chains }, { "Cache-Control": "public, max-age=300" });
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

      return jsonResponse(404, {
        error: "Not Found",
        path: pathname,
        availableEndpoints: [
          "/",
          "/health",
          "/v1/chains",
          "/.well-known/x402",
          "/openapi.json",
          "/.well-known/mcp/server-card.json",
          "/mcp",
          "/v1/risk/preview",
          FULL_RISK_PATH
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
    fetchFn: options.fetchFn,
    replayCache,
    startedAt: options.startedAt ?? MODULE_STARTED_AT
  });
  return handler(request);
}
