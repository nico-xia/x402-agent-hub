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

export type PaidPolymarketRoute = "trending" | "search";

export const SERVICE_VERSION = "1.2.0";

export const ROUTE_DESCRIPTIONS: Record<PaidPolymarketRoute, string> = {
  trending:
    "Real-time Polymarket trending active prediction markets with structured win probabilities, 24h volume, liquidity, impliedSum, and spread/arbitrage signals ($0.01 Base USDC).",
  search:
    "Keyword search across active Polymarket prediction markets with implied outcome probabilities, arbitrage signals, and liquidity scores ($0.01 Base USDC)."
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

const QUERY_PARAM_SCHEMAS: Record<PaidPolymarketRoute, Record<string, unknown>> = {
  trending: {
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Maximum number of markets to return (default 20, max 100)"
    },
    minLiquidity: {
      type: "number",
      minimum: 0,
      description: "Minimum market liquidity in USD"
    },
    minVolume24h: {
      type: "number",
      minimum: 0,
      description: "Minimum 24-hour trading volume in USD"
    },
    sortBy: {
      type: "string",
      enum: ["volume24h", "liquidity", "spread", "impliedEdge"],
      description: "Sort field: volume24h (default), liquidity, spread, or impliedEdge"
    }
  },
  search: {
    q: {
      type: "string",
      description: "Keyword query to search active Polymarket prediction markets (e.g. bitcoin, fed, ethereum)"
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Maximum number of markets to return (default 20, max 100)"
    },
    minLiquidity: {
      type: "number",
      minimum: 0,
      description: "Minimum market liquidity in USD"
    }
  }
};

const MARKET_ITEM_SCHEMA = {
  type: "object",
  required: ["id", "slug", "question", "url", "outcomes", "impliedSum", "volume24h", "liquidity", "liquidityScore", "arbitrageSignal"],
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    question: { type: "string" },
    url: { type: "string" },
    category: { type: ["string", "null"] },
    endDate: { type: ["string", "null"] },
    active: { type: "boolean" },
    closed: { type: "boolean" },
    outcomes: {
      type: "array",
      items: {
        type: "object",
        required: ["outcome", "probability", "probabilityPct"],
        properties: {
          outcome: { type: "string" },
          probability: { type: "number" },
          probabilityPct: { type: "number" }
        }
      }
    },
    leadingOutcome: { type: ["string", "null"] },
    leadingProbability: { type: ["number", "null"] },
    impliedSum: { type: "number" },
    volume24h: { type: "number" },
    totalVolume: { type: "number" },
    liquidity: { type: "number" },
    bestBid: { type: ["number", "null"] },
    bestAsk: { type: ["number", "null"] },
    spread: { type: ["number", "null"] },
    lastTradePrice: { type: ["number", "null"] },
    oneDayPriceChange: { type: ["number", "null"] },
    liquidityScore: { type: "number" },
    arbitrageSignal: {
      type: "object",
      required: ["impliedDeviation", "hasSpreadSignal", "signal"],
      properties: {
        impliedDeviation: { type: "number" },
        hasSpreadSignal: { type: "boolean" },
        signal: { type: "string" }
      }
    }
  }
};

const PAYMENT_RECEIPT_SCHEMA = {
  type: "object",
  properties: {
    success: { type: "boolean" },
    network: { type: "string" },
    payer: { type: "string" },
    transaction: { type: "string" },
    settled: { type: "boolean" }
  }
};

const OUTPUT_SCHEMAS: Record<PaidPolymarketRoute, Record<string, unknown>> = {
  trending: {
    type: "object",
    required: ["endpoint", "filter", "generatedAt", "source", "cached", "totalMarketsScanned", "totalMatched", "items", "paymentReceipt"],
    properties: {
      endpoint: { type: "string" },
      filter: { type: "object" },
      generatedAt: { type: "string", format: "date-time" },
      source: { type: "string" },
      cached: { type: "boolean" },
      totalMarketsScanned: { type: "integer", minimum: 0 },
      totalMatched: { type: "integer", minimum: 0 },
      items: { type: "array", items: MARKET_ITEM_SCHEMA },
      paymentReceipt: PAYMENT_RECEIPT_SCHEMA
    }
  },
  search: {
    type: "object",
    required: ["endpoint", "query", "generatedAt", "source", "cached", "totalMarketsScanned", "totalMatched", "items", "paymentReceipt"],
    properties: {
      endpoint: { type: "string" },
      query: { type: "string" },
      generatedAt: { type: "string", format: "date-time" },
      source: { type: "string" },
      cached: { type: "boolean" },
      totalMarketsScanned: { type: "integer", minimum: 0 },
      totalMatched: { type: "integer", minimum: 0 },
      items: { type: "array", items: MARKET_ITEM_SCHEMA },
      paymentReceipt: PAYMENT_RECEIPT_SCHEMA
    }
  }
};

const EXAMPLE_MARKET = {
  id: "7697951",
  slug: "will-bitcoin-hit-150k-in-2026",
  question: "Will Bitcoin hit $150k in 2026?",
  url: "https://polymarket.com/market/will-bitcoin-hit-150k-in-2026",
  category: "Crypto",
  endDate: "2026-12-31T23:59:59Z",
  active: true,
  closed: false,
  outcomes: [
    { outcome: "Yes", probability: 0.62, probabilityPct: 62 },
    { outcome: "No", probability: 0.38, probabilityPct: 38 }
  ],
  leadingOutcome: "Yes",
  leadingProbability: 0.62,
  impliedSum: 1,
  volume24h: 1647122.31,
  totalVolume: 8520000.5,
  liquidity: 425000.75,
  bestBid: 0.61,
  bestAsk: 0.63,
  spread: 0.02,
  lastTradePrice: 0.62,
  oneDayPriceChange: 0.04,
  liquidityScore: 93.4,
  arbitrageSignal: {
    impliedDeviation: 0,
    hasSpreadSignal: false,
    signal: "balanced"
  }
};

export function buildBazaarExtension(route: PaidPolymarketRoute): X402BazaarExtension {
  const isTrending = route === "trending";
  const exampleQueryParams = isTrending
    ? { limit: 10, minLiquidity: 50000, minVolume24h: 10000, sortBy: "volume24h" }
    : { q: "bitcoin", limit: 10, minLiquidity: 10000 };

  const exampleOutput: Record<string, unknown> = isTrending
    ? {
        endpoint: "/v1/markets/trending",
        filter: exampleQueryParams,
        generatedAt: "2026-12-24T00:00:00.000Z",
        source: "polymarket-gamma",
        cached: false,
        totalMarketsScanned: 200,
        totalMatched: 45,
        items: [EXAMPLE_MARKET],
        paymentReceipt: {
          success: true,
          network: "eip155:8453",
          payer: "0x1111111111111111111111111111111111111111",
          transaction: "0x0000000000000000000000000000000000000000000000000000000000000001",
          settled: true
        }
      }
    : {
        endpoint: "/v1/markets/search",
        query: "bitcoin",
        generatedAt: "2026-12-24T00:00:00.000Z",
        source: "polymarket-gamma",
        cached: false,
        totalMarketsScanned: 200,
        totalMatched: 6,
        items: [EXAMPLE_MARKET],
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
  const trendingUrl = `${normalizedBase}/v1/markets/trending`;
  const searchUrl = `${normalizedBase}/v1/markets/search`;

  const trendingReq = buildPaymentRequirements(
    config,
    trendingUrl,
    config.priceTrendingAtomic,
    ROUTE_DESCRIPTIONS.trending
  );
  const searchReq = buildPaymentRequirements(
    config,
    searchUrl,
    config.priceSearchAtomic,
    ROUTE_DESCRIPTIONS.search
  );

  return {
    x402Version: 2,
    service: {
      name: "x402-polymarket-intel",
      version: SERVICE_VERSION,
      description:
        "Real-time Polymarket prediction market probabilities, 24h volume, liquidity scores, and spread/arbitrage signals with $0.01 Base USDC x402 micropayments",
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
        path: "/v1/markets/trending",
        method: "GET",
        priceAtomic: config.priceTrendingAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceTrendingAtomic),
        description: trendingReq.description,
        accepts: [trendingReq],
        extensions: { bazaar: buildBazaarExtension("trending") }
      },
      {
        path: "/v1/markets/search",
        method: "GET",
        priceAtomic: config.priceSearchAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceSearchAtomic),
        description: searchReq.description,
        accepts: [searchReq],
        extensions: { bazaar: buildBazaarExtension("search") }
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
