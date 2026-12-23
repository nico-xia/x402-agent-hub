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

export const SERVICE_NAME = "x402-token-risk-api";
export const SERVICE_VERSION = "1.0.0";
export const FULL_RISK_PATH = "/v1/risk/full";
export const FULL_RISK_DESCRIPTION =
  "Real-time multi-chain EVM token & contract risk report across Ethereum, Base, Arbitrum, Optimism, and X Layer with EIP-1967 proxy inspection, ERC-20 metadata, bytecode privileged selector/opcode scanning, 0-100 risk score, and actionable labels.";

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

const REQUEST_BODY_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["chain", "address"],
  properties: {
    chain: {
      type: "string",
      enum: ["ethereum", "base", "arbitrum", "optimism", "xlayer"],
      description: "Target EVM chain identifier (ethereum, base, arbitrum, optimism, or xlayer)"
    },
    address: {
      type: "string",
      pattern: "^0x[a-fA-F0-9]{40}$",
      description: "20-byte EVM contract or token address to inspect"
    }
  },
  additionalProperties: false
};

const FULL_RISK_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: [
    "endpoint",
    "chain",
    "chainId",
    "caip2",
    "address",
    "isContract",
    "riskScore",
    "safetyScore",
    "riskLevel",
    "actionableLabels",
    "token",
    "proxy",
    "bytecode",
    "summary",
    "findings",
    "recommendations",
    "analyzedAt",
    "paymentReceipt"
  ],
  properties: {
    endpoint: { type: "string" },
    chain: { type: "string", enum: ["ethereum", "base", "arbitrum", "optimism", "xlayer"] },
    chainId: { type: "integer" },
    caip2: { type: "string" },
    address: { type: "string" },
    isContract: { type: "boolean" },
    riskScore: { type: "integer", minimum: 0, maximum: 100 },
    safetyScore: { type: "integer", minimum: 0, maximum: 100 },
    riskLevel: { type: "string", enum: ["low", "medium", "high", "critical"] },
    actionableLabels: { type: "array", items: { type: "string" } },
    token: { type: "object" },
    proxy: { type: "object" },
    bytecode: { type: "object" },
    summary: { type: "object" },
    findings: { type: "array", items: { type: "object" } },
    recommendations: { type: "array", items: { type: "string" } },
    analyzedAt: { type: "string", format: "date-time" },
    paymentReceipt: { type: "object" }
  }
};

export function buildBazaarExtension(): X402BazaarExtension {
  const exampleInputBody = {
    chain: "base",
    address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
  };

  const exampleOutput: Record<string, unknown> = {
    endpoint: FULL_RISK_PATH,
    chain: "base",
    chainId: 8453,
    caip2: "eip155:8453",
    address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    isContract: true,
    riskScore: 70,
    safetyScore: 30,
    riskLevel: "high",
    actionableLabels: ["UPGRADEABLE_PROXY", "HAS_DELEGATECALL", "MINTABLE_SUPPLY", "BLACKLIST_OR_FREEZE", "PAUSABLE_TRANSFERS"],
    token: {
      name: "USD Coin",
      symbol: "USDC",
      decimals: 6,
      totalSupplyRaw: "3500000000000000",
      totalSupplyFormatted: "3500000000",
      owner: "0x2222222222222222222222222222222222222222",
      ownershipRenounced: false
    },
    proxy: {
      isProxy: true,
      standard: "EIP-1967",
      implementation: "0x3333333333333333333333333333333333333333",
      admin: "0x4444444444444444444444444444444444444444",
      beacon: null
    },
    bytecode: {
      bytecodeSizeBytes: 1024,
      implementationBytecodeSizeBytes: 8192,
      hasMetadataSuffix: true,
      selectorsDetected: [
        {
          selector: "0x40c10f19",
          signature: "mint(address,uint256)",
          category: "mint",
          label: "MINTABLE_SUPPLY",
          severity: "high",
          source: "implementation",
          description: "Contract exposes mint(address,uint256), allowing privileged actors to expand token supply."
        }
      ],
      opcodeSignals: [
        {
          opcode: "0xf4",
          mnemonic: "DELEGATECALL",
          count: 1,
          severity: "high",
          source: "contract",
          description: "Contract bytecode contains DELEGATECALL (0xf4), executing external code in this contract's storage context."
        }
      ],
      hasSelfdestruct: false,
      hasDelegatecall: true
    },
    summary: { critical: 0, high: 3, medium: 2, low: 0, info: 0, total: 5 },
    findings: [],
    recommendations: ["Audit the proxy admin address and confirm timelock + multisig governance before trusting long-term custody."],
    analyzedAt: "2026-12-22T00:00:00.000Z",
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
        method: "POST",
        bodyType: "json",
        body: exampleInputBody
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
            method: { type: "string", enum: ["POST"] },
            bodyType: { type: "string", const: "json" },
            body: REQUEST_BODY_SCHEMA
          },
          required: ["type", "method", "bodyType", "body"]
        },
        output: {
          type: "object",
          properties: {
            type: { type: "string", const: "json" },
            example: FULL_RISK_OUTPUT_SCHEMA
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
  priceAtomic = config.priceRiskFullAtomic,
  description = FULL_RISK_DESCRIPTION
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
  const fullRiskUrl = `${normalizedBase}${FULL_RISK_PATH}`;
  const fullRiskReq = buildPaymentRequirements(
    config,
    fullRiskUrl,
    config.priceRiskFullAtomic,
    FULL_RISK_DESCRIPTION
  );

  return {
    x402Version: 2,
    service: {
      name: SERVICE_NAME,
      version: SERVICE_VERSION,
      description: "KYC-free multi-chain EVM token & contract real-time RPC and bytecode risk analysis API and MCP server with x402 Base USDC micropayments",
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
        path: FULL_RISK_PATH,
        method: "POST",
        priceAtomic: config.priceRiskFullAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceRiskFullAtomic),
        description: fullRiskReq.description,
        accepts: [fullRiskReq],
        extensions: { bazaar: buildBazaarExtension() }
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
      x402Version: typeof candidate.x402Version === "number" ? candidate.x402Version : 1,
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
