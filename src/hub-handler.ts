import {
  formatUsdcFromAtomic,
  HUB_SERVICE_NAME,
  HUB_SERVICE_VERSION,
  loadHubConfig,
  type HubConfig
} from "./config.ts";
import { buildHubMcpServerCard, createHubMcpHandler, HUB_MCP_TOOLS, MCP_PROTOCOL_VERSION } from "./hub-mcp.ts";
import { buildHubOpenApiDocument } from "./hub-openapi.ts";
import { BountyRadar } from "./services/bounty-radar/engine/radar.ts";
import { createFetchHandler as createBountyHandler } from "./services/bounty-radar/fetch-handler.ts";
import type { FetchLike } from "./services/bounty-radar/types.ts";
import {
  buildDiscoveryDocument as buildBountyDiscovery,
  PaymentReplayCache
} from "./services/bounty-radar/x402/protocol.ts";
import { createFetchHandler as createSentinelHandler } from "./services/solidity-sentinel/fetch-handler.ts";
import { buildDiscoveryDocument as buildSentinelDiscovery } from "./services/solidity-sentinel/x402/protocol.ts";
import { createFetchHandler as createRiskHandler } from "./services/token-risk/fetch-handler.ts";
import { buildDiscoveryDocument as buildRiskDiscovery } from "./services/token-risk/x402/protocol.ts";
import { DeFiPulseEngine } from "./services/defi-pulse/engine/pulse.ts";
import { createFetchHandler as createDefiPulseHandler } from "./services/defi-pulse/fetch-handler.ts";
import { buildDiscoveryDocument as buildDefiPulseDiscovery } from "./services/defi-pulse/x402/protocol.ts";
import { PolymarketIntelEngine } from "./services/polymarket-intel/engine/polymarket.ts";
import { createFetchHandler as createPolymarketHandler } from "./services/polymarket-intel/fetch-handler.ts";
import { buildDiscoveryDocument as buildPolymarketDiscovery } from "./services/polymarket-intel/x402/protocol.ts";

export type FetchHandlerEnv = Record<string, string | undefined>;

export interface CreateHubHandlerOptions {
  config?: HubConfig;
  radar?: BountyRadar;
  pulse?: DeFiPulseEngine;
  polymarket?: PolymarketIntelEngine;
  fetchFn?: FetchLike;
  replayCache?: PaymentReplayCache;
  startedAt?: number;
}

export const MAX_JSON_BODY_BYTES = 1_048_576;

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE, MCP-Protocol-Version"
};

const MODULE_STARTED_AT = Date.now();
const sharedRadarByKey = new Map<string, BountyRadar>();
const sharedPulseByKey = new Map<string, DeFiPulseEngine>();
const sharedPolymarketByKey = new Map<string, PolymarketIntelEngine>();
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

function resolveRequestBaseUrl(request: Request, config: HubConfig): string {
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

function getSharedRadar(config: HubConfig, fetchFn?: FetchLike): BountyRadar {
  const br = config.bountyRadar;
  if (fetchFn) {
    return new BountyRadar({
      cacheTtlMs: br.cacheTtlMs,
      githubToken: br.githubToken,
      upstreamTimeoutMs: br.upstreamTimeoutMs,
      fetchFn
    });
  }
  const key = `${br.cacheTtlMs}|${br.upstreamTimeoutMs}|${br.githubToken ?? ""}`;
  let radar = sharedRadarByKey.get(key);
  if (!radar) {
    radar = new BountyRadar({
      cacheTtlMs: br.cacheTtlMs,
      githubToken: br.githubToken,
      upstreamTimeoutMs: br.upstreamTimeoutMs
    });
    sharedRadarByKey.set(key, radar);
  }
  return radar;
}

function getSharedPulse(config: HubConfig, fetchFn?: FetchLike): DeFiPulseEngine {
  const dp = config.defiPulse;
  if (fetchFn) {
    return new DeFiPulseEngine({
      rpcUrls: dp.rpcUrls,
      yieldsCacheTtlMs: dp.yieldsCacheTtlMs,
      pricesCacheTtlMs: dp.pricesCacheTtlMs,
      upstreamTimeoutMs: dp.upstreamTimeoutMs,
      fetchFn
    });
  }
  const key = `${dp.rpcUrls.ethereum}|${dp.rpcUrls.base}|${dp.yieldsCacheTtlMs}|${dp.pricesCacheTtlMs}|${dp.upstreamTimeoutMs}`;
  let pulse = sharedPulseByKey.get(key);
  if (!pulse) {
    pulse = new DeFiPulseEngine({
      rpcUrls: dp.rpcUrls,
      yieldsCacheTtlMs: dp.yieldsCacheTtlMs,
      pricesCacheTtlMs: dp.pricesCacheTtlMs,
      upstreamTimeoutMs: dp.upstreamTimeoutMs
    });
    sharedPulseByKey.set(key, pulse);
  }
  return pulse;
}

function getSharedPolymarket(config: HubConfig, fetchFn?: FetchLike): PolymarketIntelEngine {
  const pm = config.polymarketIntel;
  if (fetchFn) {
    return new PolymarketIntelEngine({
      gammaApiBaseUrl: pm.gammaApiBaseUrl,
      marketsCacheTtlMs: pm.marketsCacheTtlMs,
      upstreamTimeoutMs: pm.upstreamTimeoutMs,
      fetchFn
    });
  }
  const key = `${pm.gammaApiBaseUrl}|${pm.marketsCacheTtlMs}|${pm.upstreamTimeoutMs}`;
  let engine = sharedPolymarketByKey.get(key);
  if (!engine) {
    engine = new PolymarketIntelEngine({
      gammaApiBaseUrl: pm.gammaApiBaseUrl,
      marketsCacheTtlMs: pm.marketsCacheTtlMs,
      upstreamTimeoutMs: pm.upstreamTimeoutMs
    });
    sharedPolymarketByKey.set(key, engine);
  }
  return engine;
}

export function buildHubDiscoveryDocument(config: HubConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const bountyDoc = buildBountyDiscovery(config.bountyRadar, `${normalizedBase}/bounty-radar`);
  const sentinelDoc = buildSentinelDiscovery(config.soliditySentinel, `${normalizedBase}/solidity-sentinel`);
  const riskDoc = buildRiskDiscovery(config.tokenRisk, `${normalizedBase}/token-risk`);
  const defiPulseDoc = buildDefiPulseDiscovery(config.defiPulse, `${normalizedBase}/defi-pulse`);
  const polymarketDoc = buildPolymarketDiscovery(config.polymarketIntel, `${normalizedBase}/polymarket-intel`);

  const prefixResources = (
    prefix: string,
    serviceName: string,
    resources: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> =>
    resources.map((res) => ({
      ...res,
      service: serviceName,
      path: `${prefix}${String(res.path)}`
    }));

  const resources = [
    ...prefixResources("/bounty-radar", "web3-bounty-radar", bountyDoc.resources as unknown as Array<Record<string, unknown>>),
    ...prefixResources("/solidity-sentinel", "x402-solidity-sentinel", sentinelDoc.resources as unknown as Array<Record<string, unknown>>),
    ...prefixResources("/token-risk", "x402-token-risk-api", riskDoc.resources as unknown as Array<Record<string, unknown>>),
    ...prefixResources("/defi-pulse", "x402-defi-pulse", defiPulseDoc.resources as unknown as Array<Record<string, unknown>>),
    ...prefixResources("/polymarket-intel", "x402-polymarket-intel", polymarketDoc.resources as unknown as Array<Record<string, unknown>>)
  ];

  return {
    x402Version: 2,
    service: {
      name: HUB_SERVICE_NAME,
      version: HUB_SERVICE_VERSION,
      description:
        "Unified zero-dependency x402 commercial gateway aggregating Web3 Bounty Radar, Solidity Sentinel, Token Risk API, DeFi Pulse, and Polymarket Intel with Base USDC micropayments",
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
    resources
  };
}

function buildServiceCatalog(config: HubConfig): Array<Record<string, unknown>> {
  return [
    {
      id: "bounty-radar",
      name: "web3-bounty-radar",
      prefix: "/bounty-radar",
      description: "KYC-free real-time Web3 & OSS bounty intelligence (Immunefi + GitHub USDC/Wave)",
      freeEndpoints: ["GET /bounty-radar/health", "GET /bounty-radar/v1/bounties/preview"],
      paidEndpoints: [
        {
          method: "GET",
          path: "/bounty-radar/v1/bounties/verified",
          priceUsdc: formatUsdcFromAtomic(config.bountyRadar.priceVerifiedAtomic),
          priceAtomic: config.bountyRadar.priceVerifiedAtomic
        },
        {
          method: "GET",
          path: "/bounty-radar/v1/bounties/search",
          priceUsdc: formatUsdcFromAtomic(config.bountyRadar.priceSearchAtomic),
          priceAtomic: config.bountyRadar.priceSearchAtomic
        }
      ]
    },
    {
      id: "solidity-sentinel",
      name: "x402-solidity-sentinel",
      prefix: "/solidity-sentinel",
      description: "Defensive Solidity static security analyzer across 18 high-signal vulnerability rules",
      freeEndpoints: [
        "GET /solidity-sentinel/health",
        "GET /solidity-sentinel/v1/rules",
        "POST /solidity-sentinel/v1/scan/preview"
      ],
      paidEndpoints: [
        {
          method: "POST",
          path: "/solidity-sentinel/v1/scan/full",
          priceUsdc: formatUsdcFromAtomic(config.soliditySentinel.priceScanFullAtomic),
          priceAtomic: config.soliditySentinel.priceScanFullAtomic
        }
      ]
    },
    {
      id: "token-risk",
      name: "x402-token-risk-api",
      prefix: "/token-risk",
      description: "Multi-chain EVM token & contract real-time RPC and bytecode risk analyzer (Ethereum, Base, Arbitrum, Optimism, X Layer)",
      freeEndpoints: [
        "GET /token-risk/health",
        "GET /token-risk/v1/chains",
        "POST /token-risk/v1/risk/preview"
      ],
      paidEndpoints: [
        {
          method: "POST",
          path: "/token-risk/v1/risk/full",
          priceUsdc: formatUsdcFromAtomic(config.tokenRisk.priceRiskFullAtomic),
          priceAtomic: config.tokenRisk.priceRiskFullAtomic
        }
      ]
    },
    {
      id: "defi-pulse",
      name: "x402-defi-pulse",
      prefix: "/defi-pulse",
      description: "Real-time DeFiLlama top yields, multi-chain token USD prices, and Ethereum/Base gas telemetry ($0.01 Base USDC)",
      freeEndpoints: [
        "GET /defi-pulse/health",
        "GET /defi-pulse/v1/gas/preview"
      ],
      paidEndpoints: [
        {
          method: "GET",
          path: "/defi-pulse/v1/yields/top",
          priceUsdc: formatUsdcFromAtomic(config.defiPulse.priceYieldsTopAtomic),
          priceAtomic: config.defiPulse.priceYieldsTopAtomic
        },
        {
          method: "GET",
          path: "/defi-pulse/v1/prices",
          priceUsdc: formatUsdcFromAtomic(config.defiPulse.pricePricesAtomic),
          priceAtomic: config.defiPulse.pricePricesAtomic
        }
      ]
    },
    {
      id: "polymarket-intel",
      name: "x402-polymarket-intel",
      prefix: "/polymarket-intel",
      description: "Real-time Polymarket prediction market probabilities, 24h volume, liquidity scores, and spread/arbitrage signals ($0.01 Base USDC)",
      freeEndpoints: [
        "GET /polymarket-intel/health",
        "GET /polymarket-intel/v1/markets/preview"
      ],
      paidEndpoints: [
        {
          method: "GET",
          path: "/polymarket-intel/v1/markets/trending",
          priceUsdc: formatUsdcFromAtomic(config.polymarketIntel.priceTrendingAtomic),
          priceAtomic: config.polymarketIntel.priceTrendingAtomic
        },
        {
          method: "GET",
          path: "/polymarket-intel/v1/markets/search",
          priceUsdc: formatUsdcFromAtomic(config.polymarketIntel.priceSearchAtomic),
          priceAtomic: config.polymarketIntel.priceSearchAtomic
        }
      ]
    }
  ];
}

function rewriteRequestForPrefix(request: Request, url: URL, prefix: string): Request {
  const strippedPath = url.pathname.slice(prefix.length) || "/";
  const targetUrl = new URL(url.toString());
  targetUrl.pathname = strippedPath;
  return new Request(targetUrl.toString(), request);
}

export function createHubHandler(options: CreateHubHandlerOptions = {}): (request: Request) => Promise<Response> {
  const config = options.config ?? loadHubConfig();
  const radar =
    options.radar ??
    new BountyRadar({
      cacheTtlMs: config.bountyRadar.cacheTtlMs,
      githubToken: config.bountyRadar.githubToken,
      upstreamTimeoutMs: config.bountyRadar.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const pulse =
    options.pulse ??
    new DeFiPulseEngine({
      rpcUrls: config.defiPulse.rpcUrls,
      yieldsCacheTtlMs: config.defiPulse.yieldsCacheTtlMs,
      pricesCacheTtlMs: config.defiPulse.pricesCacheTtlMs,
      upstreamTimeoutMs: config.defiPulse.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const polymarket =
    options.polymarket ??
    new PolymarketIntelEngine({
      gammaApiBaseUrl: config.polymarketIntel.gammaApiBaseUrl,
      marketsCacheTtlMs: config.polymarketIntel.marketsCacheTtlMs,
      upstreamTimeoutMs: config.polymarketIntel.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const replayCache = options.replayCache ?? new PaymentReplayCache();
  const startedAt = options.startedAt ?? Date.now();

  const bountyHandler = createBountyHandler({
    config: config.bountyRadar,
    radar,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt,
    mountPrefix: "/bounty-radar"
  });
  const sentinelHandler = createSentinelHandler({
    config: config.soliditySentinel,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt,
    mountPrefix: "/solidity-sentinel"
  });
  const riskHandler = createRiskHandler({
    config: config.tokenRisk,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt,
    mountPrefix: "/token-risk"
  });
  const defiPulseHandler = createDefiPulseHandler({
    config: config.defiPulse,
    pulse,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt,
    mountPrefix: "/defi-pulse"
  });
  const polymarketHandler = createPolymarketHandler({
    config: config.polymarketIntel,
    polymarket,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt,
    mountPrefix: "/polymarket-intel"
  });

  const hubMcpHandler = createHubMcpHandler({
    config,
    radar,
    pulse,
    polymarket,
    replayCache,
    fetchFn: options.fetchFn
  });

  return async (request: Request): Promise<Response> => {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const baseUrl = resolveRequestBaseUrl(request, config);
      const url = new URL(request.url, baseUrl);
      const pathname = url.pathname;

      // Prefix routing to the 5 mounted x402 sub-services
      if (pathname === "/bounty-radar" || pathname.startsWith("/bounty-radar/")) {
        return bountyHandler(rewriteRequestForPrefix(request, url, "/bounty-radar"));
      }
      if (pathname === "/solidity-sentinel" || pathname.startsWith("/solidity-sentinel/")) {
        return sentinelHandler(rewriteRequestForPrefix(request, url, "/solidity-sentinel"));
      }
      if (pathname === "/token-risk" || pathname.startsWith("/token-risk/")) {
        return riskHandler(rewriteRequestForPrefix(request, url, "/token-risk"));
      }
      if (pathname === "/defi-pulse" || pathname.startsWith("/defi-pulse/")) {
        return defiPulseHandler(rewriteRequestForPrefix(request, url, "/defi-pulse"));
      }
      if (pathname === "/polymarket-intel" || pathname.startsWith("/polymarket-intel/")) {
        return polymarketHandler(rewriteRequestForPrefix(request, url, "/polymarket-intel"));
      }

      if (pathname === "/llms.txt" && request.method === "GET") {
        const llmsTxt = [
          "# x402 Agent Hub",
          "",
          "> Unified zero-dependency x402 v2 commercial API gateway & 18-tool Streamable HTTP MCP server on Base Mainnet USDC ($0.01-$0.10/call via PayAI Facilitator, zero API keys).",
          "",
          "## Discovery",
          `- x402 Discovery: ${baseUrl}/.well-known/x402`,
          `- OpenAPI 3.1: ${baseUrl}/openapi.json`,
          `- Streamable HTTP MCP (18 tools): ${baseUrl}/mcp`,
          `- MCP Server Card: ${baseUrl}/.well-known/mcp/server-card.json`,
          `- Agents JSON: ${baseUrl}/.well-known/agents.json`,
          "",
          "## Paid Endpoints (Base Mainnet USDC, x402 v2 exact)",
          `- GET ${baseUrl}/polymarket-intel/v1/markets/trending ($0.01 USDC) — Trending Polymarket prediction markets with probabilities, impliedSum & spread arbitrage signals`,
          `- GET ${baseUrl}/polymarket-intel/v1/markets/search ($0.01 USDC) — Keyword search active Polymarket markets with implied probabilities & liquidity scores`,
          `- GET ${baseUrl}/defi-pulse/v1/yields/top ($0.01 USDC) — Top verified DeFiLlama yields with TVL/stablecoin filtering`,
          `- GET ${baseUrl}/defi-pulse/v1/prices ($0.01 USDC) — Multi-chain live token prices & 24h changes`,
          `- GET ${baseUrl}/bounty-radar/v1/bounties/search ($0.02 USDC) — Filtered Web3 & OSS bounty search`,
          `- POST ${baseUrl}/token-risk/v1/risk/full ($0.03 USDC) — 5-chain EVM live RPC, EIP-1967 proxy & bytecode risk report (Ethereum/Base/Arbitrum/Optimism/X Layer)`,
          `- GET ${baseUrl}/bounty-radar/v1/bounties/verified ($0.05 USDC) — Scored, anti-honeypot Web3/OSS bounty feed`,
          `- POST ${baseUrl}/solidity-sentinel/v1/scan/full ($0.10 USDC) — 18-rule defensive Solidity static security audit`,
          "",
          "## Free Preview Endpoints",
          `- GET ${baseUrl}/polymarket-intel/v1/markets/preview`,
          `- GET ${baseUrl}/defi-pulse/v1/gas/preview`,
          `- GET ${baseUrl}/bounty-radar/v1/bounties/preview`,
          `- POST ${baseUrl}/solidity-sentinel/v1/scan/preview`,
          `- POST ${baseUrl}/token-risk/v1/risk/preview`,
        ].join("\n") + "\n";
        return new Response(llmsTxt, {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8", ...CORS_HEADERS }
        });
      }

      if ((pathname === "/.well-known/agents.json" || pathname === "/agents.json") && request.method === "GET") {
        return jsonResponse(200, {
          schemaVersion: "1.0",
          name: HUB_SERVICE_NAME,
          version: HUB_SERVICE_VERSION,
          baseUrl,
          mcpEndpoint: `${baseUrl}/mcp`,
          openapiUrl: `${baseUrl}/openapi.json`,
          x402DiscoveryUrl: `${baseUrl}/.well-known/x402`,
          llmsTxtUrl: `${baseUrl}/llms.txt`,
          payment: {
            protocol: "x402",
            version: 2,
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          },
          services: buildServiceCatalog(config)
        });
      }

      // Unified Streamable HTTP MCP JSON-RPC 2.0 endpoint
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

        const rpcResponse = await hubMcpHandler.handlePayload(parsed, baseUrl);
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
          service: HUB_SERVICE_NAME,
          version: HUB_SERVICE_VERSION,
          description:
            "Unified zero-dependency x402 Base USDC commercial API & MCP gateway aggregating Web3 Bounty Radar, Solidity Sentinel, Token Risk API, DeFi Pulse, and Polymarket Intel",
          endpoints: {
            health: "/health",
            x402Discovery: "/.well-known/x402",
            openApi: "/openapi.json",
            mcpServerCard: "/.well-known/mcp/server-card.json",
            mcpStreamableHttp: "/mcp"
          },
          mcpToolCount: HUB_MCP_TOOLS.length,
          services: buildServiceCatalog(config),
          payment: {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            networkAlias: config.networkAlias,
            chainId: config.chainId,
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
          service: HUB_SERVICE_NAME,
          version: HUB_SERVICE_VERSION,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          mcpToolCount: HUB_MCP_TOOLS.length,
          services: buildServiceCatalog(config),
          cache: {
            bountyRadar: radar.getCacheStatus(),
            defiPulse: pulse.getCacheStatus(),
            polymarketIntel: polymarket.getCacheStatus()
          },
          x402: {
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/.well-known/x402") {
        const doc = buildHubDiscoveryDocument(config, baseUrl);
        return jsonResponse(200, doc, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/openapi.json") {
        const spec = buildHubOpenApiDocument(config, baseUrl);
        return jsonResponse(200, spec, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/.well-known/mcp/server-card.json") {
        const card = buildHubMcpServerCard(config, baseUrl);
        return jsonResponse(200, card, { "Cache-Control": "public, max-age=60" });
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
          "/bounty-radar/*",
          "/solidity-sentinel/*",
          "/token-risk/*",
          "/defi-pulse/*",
          "/polymarket-intel/*"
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

export async function handleHubFetchRequest(
  request: Request,
  env?: FetchHandlerEnv,
  options: CreateHubHandlerOptions = {}
): Promise<Response> {
  const config = options.config ?? loadHubConfig(env);
  const radar = options.radar ?? getSharedRadar(config, options.fetchFn);
  const pulse = options.pulse ?? getSharedPulse(config, options.fetchFn);
  const polymarket = options.polymarket ?? getSharedPolymarket(config, options.fetchFn);
  const replayCache = options.replayCache ?? sharedReplayCache;
  const handler = createHubHandler({
    config,
    radar,
    pulse,
    polymarket,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt: options.startedAt ?? MODULE_STARTED_AT
  });
  return handler(request);
}
