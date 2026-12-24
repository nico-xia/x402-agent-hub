import type { AppConfig } from "./config.ts";
import type { PolymarketIntelEngine } from "./engine/polymarket.ts";
import type { FetchLike, SearchMarketsQuery, TrendingFilterQuery, TrendingSortBy } from "./types.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildPaymentRequirements,
  PaymentReplayCache,
  ROUTE_DESCRIPTIONS,
  SERVICE_VERSION,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const MCP_TOOLS = [
  {
    name: "polymarket_markets_preview",
    description: "Free preview of the top 3 active Polymarket prediction markets sorted by 24h volume with parsed win probabilities.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "polymarket_markets_trending",
    description: "Get trending active Polymarket prediction markets with win probabilities, 24h volume, liquidity, impliedSum, and spread/arbitrage signals. Requires a valid $0.01 Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum number of markets to return (default 20)" },
        minLiquidity: { type: "number", minimum: 0, description: "Minimum market liquidity in USD" },
        minVolume24h: { type: "number", minimum: 0, description: "Minimum 24-hour trading volume in USD" },
        sortBy: {
          type: "string",
          enum: ["volume24h", "liquidity", "spread", "impliedEdge"],
          description: "Sort field: volume24h, liquidity, spread, or impliedEdge"
        }
      }
    }
  },
  {
    name: "polymarket_markets_search",
    description: "Search active Polymarket prediction markets by keyword with implied probabilities, arbitrage signals, and liquidity scores. Requires a valid $0.01 Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        q: { type: "string", description: "Keyword search query (e.g. bitcoin, fed, ethereum)" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum number of markets to return (default 20)" },
        minLiquidity: { type: "number", minimum: 0, description: "Minimum market liquidity in USD" }
      }
    }
  }
];

export function buildMcpServerCard(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return {
    serverInfo: {
      name: "x402-polymarket-intel",
      version: SERVICE_VERSION,
      title: "x402 Polymarket Intel",
      description:
        "Real-time Polymarket prediction market probabilities, 24h volume, liquidity scores, and spread/arbitrage signals with $0.01 Base USDC x402 micropayments"
    },
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: "streamable-http",
      endpoint: `${normalizedBase}/mcp`
    },
    capabilities: {
      tools: { listChanged: false }
    },
    tools: MCP_TOOLS,
    authentication: {
      required: false,
      x402: {
        discovery: `${normalizedBase}/.well-known/x402`,
        network: config.network,
        asset: config.asset,
        payTo: config.payTo
      }
    },
    documentation: `${normalizedBase}/openapi.json`
  };
}

export interface McpHandlerDeps {
  config: AppConfig;
  polymarket: PolymarketIntelEngine;
  replayCache?: PaymentReplayCache;
  fetchFn?: FetchLike;
}

export function createMcpHandler(deps: McpHandlerDeps): {
  handlePayload: (payload: unknown, baseUrl?: string) => Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
} {
  const { config, polymarket, fetchFn } = deps;
  const replayCache = deps.replayCache ?? new PaymentReplayCache();

  async function handleToolCall(
    name: string,
    args: Record<string, unknown>,
    baseUrl: string
  ): Promise<unknown> {
    const normalizedBase = baseUrl.replace(/\/+$/, "");

    if (name === "polymarket_markets_preview") {
      const data = await polymarket.getMarketsPreview();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    if (name === "polymarket_markets_trending" || name === "polymarket_markets_search") {
      const isTrending = name === "polymarket_markets_trending";
      const route = isTrending ? "trending" : "search";
      const path = isTrending ? "/v1/markets/trending" : "/v1/markets/search";
      const price = isTrending ? config.priceTrendingAtomic : config.priceSearchAtomic;
      const requirements = buildPaymentRequirements(
        config,
        `${normalizedBase}${path}`,
        price,
        ROUTE_DESCRIPTIONS[route]
      );
      const extensions = { bazaar: buildBazaarExtension(route) };

      const xPayment = typeof args.x_payment === "string" ? args.x_payment : "";
      if (!xPayment) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ status: 402, ...build402Body(requirements, "X-PAYMENT header is required", extensions) }, null, 2)
            }
          ]
        };
      }

      const verification = await verifyAndSettlePayment(xPayment, requirements, config, {
        fetchFn,
        replayCache
      });
      if (!verification.ok) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { status: verification.statusCode, ...build402Body(requirements, verification.error, extensions) },
                null,
                2
              )
            }
          ]
        };
      }

      if (isTrending) {
        const rawSort = typeof args.sortBy === "string" ? args.sortBy : undefined;
        const sortBy: TrendingSortBy | undefined =
          rawSort === "volume24h" || rawSort === "liquidity" || rawSort === "spread" || rawSort === "impliedEdge"
            ? rawSort
            : undefined;
        const filter: TrendingFilterQuery = {
          limit: typeof args.limit === "number" ? args.limit : undefined,
          minLiquidity: typeof args.minLiquidity === "number" ? args.minLiquidity : undefined,
          minVolume24h: typeof args.minVolume24h === "number" ? args.minVolume24h : undefined,
          sortBy
        };
        const result = await polymarket.getTrendingMarkets(filter);
        return {
          content: [{ type: "text", text: JSON.stringify({ endpoint: path, filter, ...result, paymentReceipt: verification }, null, 2) }]
        };
      }

      const searchQuery: SearchMarketsQuery = {
        q: typeof args.q === "string" ? args.q : undefined,
        limit: typeof args.limit === "number" ? args.limit : undefined,
        minLiquidity: typeof args.minLiquidity === "number" ? args.minLiquidity : undefined
      };
      const result = await polymarket.searchMarkets(searchQuery);
      return {
        content: [{ type: "text", text: JSON.stringify({ endpoint: path, ...result, paymentReceipt: verification }, null, 2) }]
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  }

  async function handleSingle(raw: unknown, baseUrl: string): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }

    const req = raw as JsonRpcRequest;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || !req.method) {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        error: { code: -32600, message: "Invalid Request: expected jsonrpc 2.0 and method" }
      };
    }

    const isNotification = req.id === undefined || req.method.startsWith("notifications/");
    if (req.method === "notifications/initialized" || (isNotification && req.id === undefined)) {
      return null;
    }

    const id = req.id ?? null;
    try {
      if (req.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "x402-polymarket-intel", version: SERVICE_VERSION }
          }
        };
      }

      if (req.method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (req.method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }

      if (req.method === "tools/call") {
        const params = req.params ?? {};
        const name = typeof params.name === "string" ? params.name : "";
        const args = (params.arguments && typeof params.arguments === "object"
          ? params.arguments
          : {}) as Record<string, unknown>;
        const result = await handleToolCall(name, args, baseUrl);
        return { jsonrpc: "2.0", id, result };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` }
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err)
        }
      };
    }
  }

  async function handlePayload(
    payload: unknown,
    baseUrl = config.publicBaseUrl
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty batch" } };
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of payload) {
        const res = await handleSingle(item, baseUrl);
        if (res) responses.push(res);
      }
      return responses.length > 0 ? responses : null;
    }
    return handleSingle(payload, baseUrl);
  }

  return { handlePayload };
}
