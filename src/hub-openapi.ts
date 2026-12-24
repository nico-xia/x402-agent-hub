import { HUB_SERVICE_NAME, HUB_SERVICE_VERSION, type HubConfig } from "./config.ts";
import { buildOpenApiDocument as buildBountyOpenApi } from "./services/bounty-radar/openapi.ts";
import { buildOpenApiDocument as buildDefiPulseOpenApi } from "./services/defi-pulse/openapi.ts";
import { buildOpenApiDocument as buildPolymarketOpenApi } from "./services/polymarket-intel/openapi.ts";
import { buildOpenApiDocument as buildSentinelOpenApi } from "./services/solidity-sentinel/openapi.ts";
import { buildOpenApiDocument as buildRiskOpenApi } from "./services/token-risk/openapi.ts";

function rewriteRefs(value: unknown, schemaPrefix: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteRefs(item, schemaPrefix));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "$ref" && typeof v === "string" && v.startsWith("#/components/schemas/")) {
        const name = v.slice("#/components/schemas/".length);
        out[k] = `#/components/schemas/${schemaPrefix}_${name}`;
      } else {
        out[k] = rewriteRefs(v, schemaPrefix);
      }
    }
    return out;
  }
  return value;
}

function mergeSubServiceSpec(
  spec: Record<string, unknown>,
  routePrefix: string,
  schemaPrefix: string,
  tagPrefix: string,
  targetPaths: Record<string, unknown>,
  targetSchemas: Record<string, unknown>
): void {
  const paths = (spec.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  for (const [subPath, pathItem] of Object.entries(paths)) {
    const fullPath = subPath === "/" ? routePrefix : `${routePrefix}${subPath}`;
    const rewritten = rewriteRefs(pathItem, schemaPrefix) as Record<string, Record<string, unknown>>;
    for (const op of Object.values(rewritten)) {
      if (op && typeof op === "object") {
        if (typeof op.operationId === "string") {
          op.operationId = `${schemaPrefix}_${op.operationId}`;
        }
        op.tags = [tagPrefix];
      }
    }
    targetPaths[fullPath] = rewritten;
  }

  const components = (spec.components ?? {}) as { schemas?: Record<string, unknown> };
  if (components.schemas) {
    for (const [name, schema] of Object.entries(components.schemas)) {
      targetSchemas[`${schemaPrefix}_${name}`] = rewriteRefs(schema, schemaPrefix);
    }
  }
}

export function buildHubOpenApiDocument(config: HubConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const bountySpec = buildBountyOpenApi(config.bountyRadar, `${normalizedBase}/bounty-radar`);
  const sentinelSpec = buildSentinelOpenApi(config.soliditySentinel, `${normalizedBase}/solidity-sentinel`);
  const riskSpec = buildRiskOpenApi(config.tokenRisk, `${normalizedBase}/token-risk`);
  const defiPulseSpec = buildDefiPulseOpenApi(config.defiPulse, `${normalizedBase}/defi-pulse`);
  const polymarketSpec = buildPolymarketOpenApi(config.polymarketIntel, `${normalizedBase}/polymarket-intel`);

  const paths: Record<string, unknown> = {
    "/": {
      get: {
        tags: ["Hub"],
        operationId: "hubOverview",
        summary: "Unified x402 Agent Hub overview and service catalog",
        responses: {
          "200": { description: "Hub metadata, service catalog, and unified Base USDC payment configuration" }
        }
      }
    },
    "/health": {
      get: {
        tags: ["Hub"],
        operationId: "hubHealth",
        summary: "Unified health check across all mounted services",
        responses: {
          "200": { description: "Service health status and x402 configuration" }
        }
      }
    },
    "/.well-known/x402": {
      get: {
        tags: ["Hub"],
        operationId: "hubX402Discovery",
        summary: "Aggregated x402 v2 discovery document for all 8 Base USDC paid endpoints",
        responses: {
          "200": { description: "x402 discovery document with Bazaar extensions for all paid endpoints" }
        }
      }
    },
    "/openapi.json": {
      get: {
        tags: ["Hub"],
        operationId: "hubOpenApi",
        summary: "Complete merged OpenAPI 3.1.0 specification for all hub and sub-service endpoints",
        responses: {
          "200": { description: "OpenAPI 3.1.0 JSON document" }
        }
      }
    },
    "/.well-known/mcp/server-card.json": {
      get: {
        tags: ["Hub MCP"],
        operationId: "hubMcpServerCard",
        summary: "Unified MCP server card exposing all 18 tools over Streamable HTTP",
        responses: {
          "200": { description: "MCP server card JSON" }
        }
      }
    },
    "/mcp": {
      post: {
        tags: ["Hub MCP"],
        operationId: "hubPostMcp",
        summary: "Unified Streamable HTTP MCP JSON-RPC 2.0 endpoint aggregating all 18 tools",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/HubJsonRpcRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "JSON-RPC 2.0 response",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/HubJsonRpcResponse" }
              }
            }
          },
          "202": { description: "Accepted JSON-RPC notification" },
          "400": { description: "Malformed JSON-RPC payload" }
        }
      }
    }
  };

  const schemas: Record<string, unknown> = {
    HubJsonRpcRequest: {
      type: "object",
      required: ["jsonrpc", "method"],
      properties: {
        jsonrpc: { type: "string", const: "2.0" },
        id: { type: ["string", "number", "null"] },
        method: { type: "string" },
        params: { type: "object" }
      }
    },
    HubJsonRpcResponse: {
      type: "object",
      required: ["jsonrpc", "id"],
      properties: {
        jsonrpc: { type: "string", const: "2.0" },
        id: { type: ["string", "number", "null"] },
        result: { type: "object" },
        error: {
          type: "object",
          properties: {
            code: { type: "integer" },
            message: { type: "string" }
          }
        }
      }
    }
  };

  mergeSubServiceSpec(bountySpec, "/bounty-radar", "BountyRadar", "Bounty Radar", paths, schemas);
  mergeSubServiceSpec(sentinelSpec, "/solidity-sentinel", "SoliditySentinel", "Solidity Sentinel", paths, schemas);
  mergeSubServiceSpec(riskSpec, "/token-risk", "TokenRisk", "Token Risk", paths, schemas);
  mergeSubServiceSpec(defiPulseSpec, "/defi-pulse", "DefiPulse", "DeFi Pulse", paths, schemas);
  mergeSubServiceSpec(polymarketSpec, "/polymarket-intel", "PolymarketIntel", "Polymarket Intel", paths, schemas);

  return {
    openapi: "3.1.0",
    info: {
      title: HUB_SERVICE_NAME,
      version: HUB_SERVICE_VERSION,
      summary: "Unified zero-dependency x402 Base USDC commercial API & MCP gateway",
      description:
        "Single-deployment edge gateway aggregating Web3 Bounty Radar, x402 Solidity Sentinel, x402 Token Risk API, x402 DeFi Pulse, and x402 Polymarket Intel with 8 x402-monetized Base USDC endpoints and 18 Streamable HTTP MCP tools.",
      contact: {
        name: "nico-xia",
        url: "https://github.com/nico-xia/x402-agent-hub",
        email: "372407961+nico-xia@users.noreply.github.com"
      },
      license: {
        name: "MIT",
        identifier: "MIT"
      }
    },
    servers: [
      {
        url: normalizedBase,
        description: "Active x402-agent-hub gateway"
      }
    ],
    tags: [
      { name: "Hub", description: "Unified hub discovery, health, x402, and OpenAPI endpoints" },
      { name: "Hub MCP", description: "Unified Streamable HTTP MCP server exposing all 18 tools" },
      { name: "Bounty Radar", description: "Web3 & OSS bounty intelligence endpoints (/bounty-radar/*)" },
      { name: "Solidity Sentinel", description: "Defensive Solidity static security analyzer (/solidity-sentinel/*)" },
      { name: "Token Risk", description: "Multi-chain EVM token & contract risk analysis (/token-risk/*)" },
      { name: "DeFi Pulse", description: "Real-time DeFiLlama yields, multi-chain prices, and Ethereum/Base gas telemetry (/defi-pulse/*)" },
      { name: "Polymarket Intel", description: "Real-time Polymarket prediction market probabilities, volume, liquidity, and arbitrage signals (/polymarket-intel/*)" }
    ],
    paths,
    components: {
      securitySchemes: {
        x402Payment: {
          type: "apiKey",
          in: "header",
          name: "X-PAYMENT",
          description: "Base64-encoded x402 Base USDC payment authorization"
        }
      },
      schemas
    }
  };
}
