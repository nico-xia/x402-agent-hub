import type { AppConfig } from "./config.ts";
import type { DeFiPulseEngine } from "./engine/pulse.ts";
import type { FetchLike, YieldsFilterQuery } from "./types.ts";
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
    name: "defi_pulse_gas_preview",
    description: "Free live Ethereum and Base gas price preview in Gwei via public EVM RPC eth_gasPrice.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "defi_pulse_yields_top",
    description: "Get real-time DeFiLlama top yield pools sorted by APY with chain, stablecoinOnly, minTvlUsd, and limit filters. Requires a valid $0.01 Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        chain: { type: "string", description: "Chain name filter (e.g. Base, Ethereum, Arbitrum, Solana)" },
        stablecoinOnly: { type: "boolean", description: "When true, return only stablecoin pools" },
        minTvlUsd: { type: "number", minimum: 0, description: "Minimum pool TVL in USD" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum number of pools to return" }
      }
    }
  },
  {
    name: "defi_pulse_prices",
    description: "Get real-time multi-chain token USD prices via DeFiLlama supporting shortcut aliases (ETH,BTC,USDC,SOL,XLM,OKB) or chain:0x... addresses. Requires a valid $0.01 Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        coins: { type: "string", description: "Comma-separated token aliases (ETH,BTC,USDC,SOL,XLM,OKB) or chain:0x... addresses" }
      }
    }
  }
];

export function buildMcpServerCard(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return {
    serverInfo: {
      name: "x402-defi-pulse",
      version: SERVICE_VERSION,
      title: "x402 DeFi Pulse",
      description: "Real-time DeFi yields, multi-chain token prices, and Ethereum/Base gas telemetry with $0.01 Base USDC x402 micropayments"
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
  pulse: DeFiPulseEngine;
  replayCache?: PaymentReplayCache;
  fetchFn?: FetchLike;
}

export function createMcpHandler(deps: McpHandlerDeps): {
  handlePayload: (payload: unknown, baseUrl?: string) => Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
} {
  const { config, pulse, fetchFn } = deps;
  const replayCache = deps.replayCache ?? new PaymentReplayCache();

  async function handleToolCall(
    name: string,
    args: Record<string, unknown>,
    baseUrl: string
  ): Promise<unknown> {
    const normalizedBase = baseUrl.replace(/\/+$/, "");

    if (name === "defi_pulse_gas_preview") {
      const data = await pulse.getGasPreview();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    if (name === "defi_pulse_yields_top" || name === "defi_pulse_prices") {
      const isYields = name === "defi_pulse_yields_top";
      const route = isYields ? "yields" : "prices";
      const path = isYields ? "/v1/yields/top" : "/v1/prices";
      const price = isYields ? config.priceYieldsTopAtomic : config.pricePricesAtomic;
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

      if (isYields) {
        const filter: YieldsFilterQuery = {
          chain: typeof args.chain === "string" ? args.chain : undefined,
          stablecoinOnly: typeof args.stablecoinOnly === "boolean" ? args.stablecoinOnly : undefined,
          minTvlUsd: typeof args.minTvlUsd === "number" ? args.minTvlUsd : undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined
        };
        const result = await pulse.getTopYields(filter);
        return {
          content: [{ type: "text", text: JSON.stringify({ endpoint: path, filter, ...result, paymentReceipt: verification }, null, 2) }]
        };
      }

      const coins = typeof args.coins === "string" ? args.coins : undefined;
      const result = await pulse.getPrices(coins);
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
            serverInfo: { name: "x402-defi-pulse", version: SERVICE_VERSION }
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
