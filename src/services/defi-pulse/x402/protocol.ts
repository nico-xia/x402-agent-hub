import { formatUsdcFromAtomic, type AppConfig } from "../config.ts";
import type {
  FetchLike,
  X402BazaarExtension,
  X402DiscoveryDocument,
  X402Extensions,
  X402PaymentPayload,
  X402PaymentRequirements,
  X402VerificationResult
} from "../types.ts";

export type PaidDefiPulseRoute = "yields" | "prices";

export const SERVICE_VERSION = "1.1.0";

export const ROUTE_DESCRIPTIONS: Record<PaidDefiPulseRoute, string> = {
  yields:
    "Real-time DeFiLlama top yield pools sorted by APY with chain, stablecoinOnly, minTvlUsd, and limit filtering ($0.01 Base USDC).",
  prices:
    "Real-time multi-chain token USD prices via DeFiLlama supporting shortcut aliases (ETH, BTC, USDC, SOL, XLM, OKB) and chain:0x... contract addresses ($0.01 Base USDC)."
};

export class PaymentReplayCache {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 300_000) {
    this.ttlMs = ttlMs;
  }

  has(key: string, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    const exp = this.seen.get(key);
    return typeof exp === "number" && exp > nowMs;
  }

  add(key: string, nowMs = Date.now()): void {
    this.prune(nowMs);
    this.seen.set(key, nowMs + this.ttlMs);
  }

  private prune(nowMs: number): void {
    for (const [k, exp] of this.seen.entries()) {
      if (exp <= nowMs) this.seen.delete(k);
    }
  }
}

const QUERY_PARAM_SCHEMAS: Record<PaidDefiPulseRoute, Record<string, unknown>> = {
  yields: {
    chain: {
      type: "string",
      description: "Filter pools by chain name (for example Base, Ethereum, Arbitrum, Solana)"
    },
    stablecoinOnly: {
      type: "boolean",
      description: "When true, return only stablecoin pools"
    },
    minTvlUsd: {
      type: "number",
      minimum: 0,
      description: "Minimum pool TVL in USD"
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Maximum number of pools to return (default 20, max 100)"
    }
  },
  prices: {
    coins: {
      type: "string",
      description: "Comma-separated token aliases (ETH,BTC,USDC,SOL,XLM,OKB) or chain:0x... addresses (for example base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913)"
    }
  }
};

const OUTPUT_SCHEMAS: Record<PaidDefiPulseRoute, Record<string, unknown>> = {
  yields: {
    type: "object",
    required: ["endpoint", "filter", "generatedAt", "source", "cached", "totalPoolsScanned", "totalMatched", "items", "paymentReceipt"],
    properties: {
      endpoint: { type: "string" },
      filter: { type: "object" },
      generatedAt: { type: "string", format: "date-time" },
      source: { type: "string" },
      cached: { type: "boolean" },
      totalPoolsScanned: { type: "integer", minimum: 0 },
      totalMatched: { type: "integer", minimum: 0 },
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["pool", "chain", "project", "symbol", "tvlUsd", "apy", "stablecoin"],
          properties: {
            pool: { type: "string" },
            chain: { type: "string" },
            project: { type: "string" },
            symbol: { type: "string" },
            tvlUsd: { type: "number" },
            apy: { type: "number" },
            apyBase: { type: ["number", "null"] },
            apyReward: { type: ["number", "null"] },
            stablecoin: { type: "boolean" },
            ilRisk: { type: ["string", "null"] },
            exposure: { type: ["string", "null"] },
            poolMeta: { type: ["string", "null"] }
          }
        }
      },
      paymentReceipt: {
        type: "object",
        properties: {
          success: { type: "boolean" },
          network: { type: "string" },
          payer: { type: "string" },
          transaction: { type: "string" },
          settled: { type: "boolean" }
        }
      }
    }
  },
  prices: {
    type: "object",
    required: ["endpoint", "generatedAt", "source", "cached", "requested", "resolvedKeys", "foundCount", "prices", "pricesByInput", "paymentReceipt"],
    properties: {
      endpoint: { type: "string" },
      generatedAt: { type: "string", format: "date-time" },
      source: { type: "string" },
      cached: { type: "boolean" },
      requested: { type: "array", items: { type: "string" } },
      resolvedKeys: { type: "array", items: { type: "string" } },
      foundCount: { type: "integer", minimum: 0 },
      prices: {
        type: "array",
        items: {
          type: "object",
          required: ["input", "coinKey", "symbol", "priceUsd", "timestamp"],
          properties: {
            input: { type: "string" },
            coinKey: { type: "string" },
            symbol: { type: "string" },
            priceUsd: { type: "number" },
            decimals: { type: ["integer", "null"] },
            timestamp: { type: "integer" },
            confidence: { type: ["number", "null"] }
          }
        }
      },
      pricesByInput: { type: "object" },
      paymentReceipt: {
        type: "object",
        properties: {
          success: { type: "boolean" },
          network: { type: "string" },
          payer: { type: "string" },
          transaction: { type: "string" },
          settled: { type: "boolean" }
        }
      }
    }
  }
};

export function buildBazaarExtension(route: PaidDefiPulseRoute): X402BazaarExtension {
  const isYields = route === "yields";
  const exampleQueryParams = isYields
    ? { chain: "Base", stablecoinOnly: true, minTvlUsd: 1000000, limit: 10 }
    : { coins: "ETH,BTC,USDC,SOL,XLM,OKB" };

  const exampleOutput: Record<string, unknown> = isYields
    ? {
        endpoint: "/v1/yields/top",
        filter: exampleQueryParams,
        generatedAt: "2026-12-23T00:00:00.000Z",
        source: "defillama-yields",
        cached: false,
        totalPoolsScanned: 18500,
        totalMatched: 42,
        items: [
          {
            pool: "aave-v3-base-usdc",
            chain: "Base",
            project: "aave-v3",
            symbol: "USDC",
            tvlUsd: 125000000,
            apy: 8.42,
            apyBase: 6.12,
            apyReward: 2.3,
            stablecoin: true,
            ilRisk: "no",
            exposure: "single",
            poolMeta: null
          }
        ],
        paymentReceipt: {
          success: true,
          network: "eip155:8453",
          payer: "0x1111111111111111111111111111111111111111",
          transaction: "0x0000000000000000000000000000000000000000000000000000000000000001",
          settled: true
        }
      }
    : {
        endpoint: "/v1/prices",
        generatedAt: "2026-12-23T00:00:00.000Z",
        source: "defillama-coins",
        cached: false,
        requested: ["ETH", "BTC", "USDC"],
        resolvedKeys: ["coingecko:ethereum", "coingecko:bitcoin", "coingecko:usd-coin"],
        foundCount: 3,
        prices: [
          {
            input: "ETH",
            coinKey: "coingecko:ethereum",
            symbol: "ETH",
            priceUsd: 3450.12,
            decimals: 18,
            timestamp: 1766448000,
            confidence: 0.99
          }
        ],
        pricesByInput: {
          ETH: {
            input: "ETH",
            coinKey: "coingecko:ethereum",
            symbol: "ETH",
            priceUsd: 3450.12,
            decimals: 18,
            timestamp: 1766448000,
            confidence: 0.99
          }
        },
        paymentReceipt: {
          success: true,
          network: "eip155:8453",
          payer: "0x1111111111111111111111111111111111111111",
          transaction: "0x0000000000000000000000000000000000000000000000000000000000000001",
          settled: true
        }
      };

  return {
    info: {
      input: {
        type: "http",
        method: "GET",
        queryParams: exampleQueryParams
      },
      output: {
        type: "json",
        example: exampleOutput
      }
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["GET"] },
            queryParams: {
              type: "object",
              properties: QUERY_PARAM_SCHEMAS[route],
              additionalProperties: false
            }
          },
          required: ["type", "method"]
        },
        output: {
          type: "object",
          properties: {
            type: { type: "string", const: "json" },
            example: OUTPUT_SCHEMAS[route]
          },
          required: ["type", "example"]
        }
      },
      required: ["input", "output"]
    }
  };
}

export function buildPaymentRequirements(
  config: AppConfig,
  resourceUrl: string,
  priceAtomic: string,
  description: string
): X402PaymentRequirements {
  return {
    scheme: "exact",
    network: config.network,
    amount: priceAtomic,
    maxAmountRequired: priceAtomic,
    resource: resourceUrl,
    description,
    mimeType: "application/json",
    payTo: config.payTo,
    maxTimeoutSeconds: 60,
    asset: config.asset,
    extra: {
      name: "USD Coin",
      version: "2",
      chainId: config.chainId,
      networkAlias: config.networkAlias,
      assetSymbol: config.assetSymbol,
      assetDecimals: config.assetDecimals
    }
  };
}

export function buildDiscoveryDocument(config: AppConfig, baseUrl = config.publicBaseUrl): X402DiscoveryDocument {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const yieldsUrl = `${normalizedBase}/v1/yields/top`;
  const pricesUrl = `${normalizedBase}/v1/prices`;

  const yieldsReq = buildPaymentRequirements(
    config,
    yieldsUrl,
    config.priceYieldsTopAtomic,
    ROUTE_DESCRIPTIONS.yields
  );
  const pricesReq = buildPaymentRequirements(
    config,
    pricesUrl,
    config.pricePricesAtomic,
    ROUTE_DESCRIPTIONS.prices
  );

  return {
    x402Version: 2,
    service: {
      name: "x402-defi-pulse",
      version: SERVICE_VERSION,
      description: "Real-time DeFi yields, multi-chain token prices, and Ethereum/Base gas telemetry with $0.01 Base USDC x402 micropayments",
      ...(config.iconUrl ? { iconUrl: config.iconUrl } : {}),
      openapiUrl: `${normalizedBase}/openapi.json`,
      mcpEndpoint: `${normalizedBase}/mcp`,
      mcpServerCardUrl: `${normalizedBase}/.well-known/mcp/server-card.json`
    },
    payment: {
      scheme: "exact",
      payTo: config.payTo,
      network: config.network,
      networkAlias: config.networkAlias,
      chainId: config.chainId,
      asset: config.asset,
      assetSymbol: config.assetSymbol,
      assetDecimals: config.assetDecimals,
      facilitatorUrl: config.facilitatorUrl
    },
    resources: [
      {
        path: "/v1/yields/top",
        method: "GET",
        priceAtomic: config.priceYieldsTopAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceYieldsTopAtomic),
        description: yieldsReq.description,
        accepts: [yieldsReq],
        extensions: { bazaar: buildBazaarExtension("yields") }
      },
      {
        path: "/v1/prices",
        method: "GET",
        priceAtomic: config.pricePricesAtomic,
        priceUsdc: formatUsdcFromAtomic(config.pricePricesAtomic),
        description: pricesReq.description,
        accepts: [pricesReq],
        extensions: { bazaar: buildBazaarExtension("prices") }
      }
    ]
  };
}

export function build402Body(
  requirements: X402PaymentRequirements,
  error = "X-PAYMENT header is required",
  extensions?: X402Extensions
): {
  x402Version: number;
  error: string;
  resource: { url: string; description: string; mimeType: string };
  accepts: X402PaymentRequirements[];
  extensions?: X402Extensions;
} {
  return {
    x402Version: 2,
    error,
    resource: {
      url: requirements.resource,
      description: requirements.description,
      mimeType: requirements.mimeType
    },
    accepts: [requirements],
    ...(extensions ? { extensions } : {})
  };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function decodeUtf8Base64(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function encodeBase64Json(value: unknown): string {
  return encodeUtf8Base64(JSON.stringify(value));
}

export function parsePaymentHeader(rawHeader: string): { ok: true; payload: X402PaymentPayload } | { ok: false; error: string } {
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty X-PAYMENT header" };
  }

  let parsed: unknown;
  try {
    const jsonText = trimmed.startsWith("{") ? trimmed : decodeUtf8Base64(trimmed);
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Malformed X-PAYMENT header: expected base64-encoded JSON" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "Invalid X-PAYMENT payload object" };
  }

  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.scheme !== "string" || candidate.scheme !== "exact") {
    return { ok: false, error: `Unsupported payment scheme: ${String(candidate.scheme)}` };
  }
  if (typeof candidate.network !== "string" || !candidate.network) {
    return { ok: false, error: "Missing network in X-PAYMENT payload" };
  }
  if (!candidate.payload || typeof candidate.payload !== "object") {
    return { ok: false, error: "Missing signed payload object in X-PAYMENT" };
  }

  return {
    ok: true,
    payload: {
      x402Version: typeof candidate.x402Version === "number" ? candidate.x402Version : 2,
      scheme: candidate.scheme,
      network: candidate.network,
      payload: candidate.payload as Record<string, unknown>
    }
  };
}

function networksMatch(submitted: string, config: AppConfig): boolean {
  const norm = submitted.trim().toLowerCase();
  return norm === config.network.toLowerCase() || norm === config.networkAlias.toLowerCase();
}

async function fingerprintPayment(rawHeader: string, payload: X402PaymentPayload): Promise<string> {
  const auth = payload.payload.authorization as Record<string, unknown> | undefined;
  const nonce = typeof auth?.nonce === "string" ? auth.nonce : "";
  const sig = typeof payload.payload.signature === "string" ? payload.payload.signature : "";
  const basis = nonce || sig ? `${payload.network}:${nonce}:${sig}` : rawHeader;
  return sha256Hex(basis);
}

function buildFacilitatorHeaders(config: AppConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (config.facilitatorAuthHeader) {
    headers.Authorization = config.facilitatorAuthHeader;
  }
  return headers;
}

export async function verifyAndSettlePayment(
  rawHeader: string,
  requirements: X402PaymentRequirements,
  config: AppConfig,
  options: { fetchFn?: FetchLike; replayCache?: PaymentReplayCache } = {}
): Promise<X402VerificationResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const replayCache = options.replayCache;

  const parsed = parsePaymentHeader(rawHeader);
  if (!parsed.ok) {
    return { ok: false, statusCode: 402, error: parsed.error };
  }

  const paymentPayload = parsed.payload;
  if (!networksMatch(paymentPayload.network, config)) {
    return {
      ok: false,
      statusCode: 402,
      error: `Invalid network "${paymentPayload.network}". Expected ${config.network} (${config.networkAlias})`
    };
  }

  const replayKey = await fingerprintPayment(rawHeader, paymentPayload);
  if (replayCache?.has(replayKey)) {
    return {
      ok: false,
      statusCode: 402,
      error: "Payment credential already used (replay detected)"
    };
  }

  const headers = buildFacilitatorHeaders(config);

  let verifyJson: { isValid?: boolean; invalidReason?: string; payer?: string };
  try {
    const verifyRes = await fetchFn(`${config.facilitatorUrl}/verify`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        x402Version: 2,
        paymentPayload,
        paymentRequirements: requirements
      }),
      signal: AbortSignal.timeout(config.upstreamTimeoutMs)
    });

    if (!verifyRes.ok) {
      return {
        ok: false,
        statusCode: 402,
        error: `Facilitator verification rejected (HTTP ${verifyRes.status})`
      };
    }

    verifyJson = (await verifyRes.json()) as { isValid?: boolean; invalidReason?: string; payer?: string };
  } catch (err) {
    return {
      ok: false,
      statusCode: 503,
      error: `x402 Facilitator unreachable: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (!verifyJson.isValid) {
    return {
      ok: false,
      statusCode: 402,
      error: verifyJson.invalidReason || "Payment signature verification failed"
    };
  }

  let txHash: string | undefined;
  let settled = false;
  let payer = verifyJson.payer;

  if (config.autoSettle) {
    try {
      const settleRes = await fetchFn(`${config.facilitatorUrl}/settle`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          x402Version: 2,
          paymentPayload,
          paymentRequirements: requirements
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs)
      });

      if (!settleRes.ok) {
        return {
          ok: false,
          statusCode: 402,
          error: `Facilitator settlement failed (HTTP ${settleRes.status})`
        };
      }

      const settleJson = (await settleRes.json()) as {
        success?: boolean;
        errorReason?: string;
        transaction?: string;
        txHash?: string;
        payer?: string;
      };

      if (settleJson.success === false) {
        return {
          ok: false,
          statusCode: 402,
          error: settleJson.errorReason || "On-chain payment settlement rejected"
        };
      }

      settled = true;
      txHash = settleJson.transaction || settleJson.txHash;
      payer = settleJson.payer || payer;
    } catch (err) {
      return {
        ok: false,
        statusCode: 503,
        error: `x402 Facilitator settlement error: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  replayCache?.add(replayKey);

  return {
    ok: true,
    statusCode: 200,
    payer,
    txHash,
    network: config.network,
    settled
  };
}
