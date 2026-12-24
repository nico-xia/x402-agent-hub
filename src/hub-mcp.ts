import { HUB_SERVICE_NAME, HUB_SERVICE_VERSION, type HubConfig } from "./config.ts";
import type { BountyRadar } from "./services/bounty-radar/engine/radar.ts";
import {
  createMcpHandler as createBountyMcpHandler,
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS as BOUNTY_MCP_TOOLS,
  type JsonRpcRequest,
  type JsonRpcResponse
} from "./services/bounty-radar/mcp-handler.ts";
import { PaymentReplayCache } from "./services/bounty-radar/x402/protocol.ts";
import {
  createMcpHandler as createSentinelMcpHandler,
  MCP_TOOLS as SENTINEL_MCP_TOOLS
} from "./services/solidity-sentinel/mcp-handler.ts";
import {
  createMcpHandler as createRiskMcpHandler,
  MCP_TOOLS as RISK_MCP_TOOLS
} from "./services/token-risk/mcp-handler.ts";
import type { DeFiPulseEngine } from "./services/defi-pulse/engine/pulse.ts";
import {
  createMcpHandler as createDefiPulseMcpHandler,
  MCP_TOOLS as DEFI_PULSE_MCP_TOOLS
} from "./services/defi-pulse/mcp-handler.ts";
import type { PolymarketIntelEngine } from "./services/polymarket-intel/engine/polymarket.ts";
import {
  createMcpHandler as createPolymarketMcpHandler,
  MCP_TOOLS as POLYMARKET_MCP_TOOLS
} from "./services/polymarket-intel/mcp-handler.ts";
import type { FetchLike } from "./services/bounty-radar/types.ts";

export { MCP_PROTOCOL_VERSION };
export type { JsonRpcRequest, JsonRpcResponse };

export const HUB_MCP_TOOLS = [
  ...BOUNTY_MCP_TOOLS,
  ...SENTINEL_MCP_TOOLS,
  ...RISK_MCP_TOOLS,
  ...DEFI_PULSE_MCP_TOOLS,
  ...POLYMARKET_MCP_TOOLS
];

const BOUNTY_TOOL_NAMES = new Set(BOUNTY_MCP_TOOLS.map((t) => t.name));
const SENTINEL_TOOL_NAMES = new Set(SENTINEL_MCP_TOOLS.map((t) => t.name));
const RISK_TOOL_NAMES = new Set(RISK_MCP_TOOLS.map((t) => t.name));
const DEFI_PULSE_TOOL_NAMES = new Set(DEFI_PULSE_MCP_TOOLS.map((t) => t.name));
const POLYMARKET_TOOL_NAMES = new Set(POLYMARKET_MCP_TOOLS.map((t) => t.name));

export function buildHubMcpServerCard(config: HubConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return {
    serverInfo: {
      name: HUB_SERVICE_NAME,
      version: HUB_SERVICE_VERSION,
      title: "x402 Agent Hub",
      description:
        "Unified zero-dependency x402 commercial gateway aggregating Web3 Bounty Radar, Solidity Sentinel, Token Risk API, DeFi Pulse, and Polymarket Intel (18 MCP tools, 8 Base USDC paid endpoints)"
    },
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: "streamable-http",
      endpoint: `${normalizedBase}/mcp`
    },
    capabilities: {
      tools: { listChanged: false }
    },
    tools: HUB_MCP_TOOLS,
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

export interface HubMcpHandlerDeps {
  config: HubConfig;
  radar: BountyRadar;
  pulse: DeFiPulseEngine;
  polymarket: PolymarketIntelEngine;
  replayCache?: PaymentReplayCache;
  fetchFn?: FetchLike;
}

export function createHubMcpHandler(deps: HubMcpHandlerDeps): {
  handlePayload: (payload: unknown, baseUrl?: string) => Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
} {
  const { config, radar, pulse, polymarket, fetchFn } = deps;
  const replayCache = deps.replayCache ?? new PaymentReplayCache();

  const bountyMcp = createBountyMcpHandler({
    config: config.bountyRadar,
    radar,
    replayCache,
    fetchFn
  });
  const sentinelMcp = createSentinelMcpHandler({
    config: config.soliditySentinel,
    replayCache,
    fetchFn
  });
  const riskMcp = createRiskMcpHandler({
    config: config.tokenRisk,
    replayCache,
    fetchFn
  });
  const defiPulseMcp = createDefiPulseMcpHandler({
    config: config.defiPulse,
    pulse,
    replayCache,
    fetchFn
  });
  const polymarketMcp = createPolymarketMcpHandler({
    config: config.polymarketIntel,
    polymarket,
    replayCache,
    fetchFn
  });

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
    const normalizedBase = baseUrl.replace(/\/+$/, "");

    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: HUB_SERVICE_NAME, version: HUB_SERVICE_VERSION }
        }
      };
    }

    if (req.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (req.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: HUB_MCP_TOOLS } };
    }

    if (req.method === "tools/call") {
      const params = req.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";

      if (BOUNTY_TOOL_NAMES.has(name)) {
        return (await bountyMcp.handlePayload(req, `${normalizedBase}/bounty-radar`)) as JsonRpcResponse | null;
      }
      if (SENTINEL_TOOL_NAMES.has(name)) {
        return (await sentinelMcp.handlePayload(req, `${normalizedBase}/solidity-sentinel`)) as JsonRpcResponse | null;
      }
      if (RISK_TOOL_NAMES.has(name)) {
        return (await riskMcp.handlePayload(req, `${normalizedBase}/token-risk`)) as JsonRpcResponse | null;
      }
      if (DEFI_PULSE_TOOL_NAMES.has(name)) {
        return (await defiPulseMcp.handlePayload(req, `${normalizedBase}/defi-pulse`)) as JsonRpcResponse | null;
      }
      if (POLYMARKET_TOOL_NAMES.has(name)) {
        return (await polymarketMcp.handlePayload(req, `${normalizedBase}/polymarket-intel`)) as JsonRpcResponse | null;
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: `Unknown tool: ${name}` }
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` }
    };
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
