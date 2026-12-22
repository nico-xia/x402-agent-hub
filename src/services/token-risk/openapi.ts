import { formatUsdcFromAtomic, type AppConfig } from "./config.ts";
import {
  buildBazaarExtension,
  FULL_RISK_DESCRIPTION,
  FULL_RISK_PATH,
  SERVICE_NAME,
  SERVICE_VERSION
} from "./x402/protocol.ts";

const X402_HEADER_PARAMS = [
  {
    name: "X-PAYMENT",
    in: "header",
    required: false,
    description: "Base64-encoded x402 payment payload authorizing Base USDC transfer.",
    schema: { type: "string" }
  },
  {
    name: "PAYMENT-SIGNATURE",
    in: "header",
    required: false,
    description: "Alternative header carrying a Base64-encoded x402 payment payload.",
    schema: { type: "string" }
  }
];

export function buildOpenApiDocument(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const fullRiskUsdc = formatUsdcFromAtomic(config.priceRiskFullAtomic);
  const fullRiskBazaar = buildBazaarExtension();

  return {
    openapi: "3.1.0",
    info: {
      title: "x402 Token Risk API",
      version: SERVICE_VERSION,
      description: "KYC-free multi-chain EVM token & contract real-time RPC and bytecode risk analysis API across Ethereum, Base, Arbitrum, Optimism, and X Layer with x402 Base USDC micropayments and Streamable HTTP MCP.",
      license: {
        name: "MIT",
        url: "https://opensource.org/licenses/MIT"
      },
      "x-service-name": SERVICE_NAME
    },
    servers: [
      {
        url: normalizedBase,
        description: "Active deployment server"
      }
    ],
    tags: [
      { name: "Discovery", description: "Health, supported chains, x402 discovery, OpenAPI, and MCP server card" },
      { name: "Token Risk", description: "Multi-chain EVM real-time RPC & bytecode risk analysis (free preview & x402 full report)" },
      { name: "MCP", description: "Streamable HTTP Model Context Protocol JSON-RPC 2.0 endpoint" }
    ],
    paths: {
      "/health": {
        get: {
          tags: ["Discovery"],
          operationId: "getHealth",
          summary: "Service health, supported chains count, and x402 pricing configuration",
          responses: {
            "200": {
              description: "Service is healthy",
              content: { "application/json": { schema: { type: "object" } } }
            }
          }
        }
      },
      "/v1/chains": {
        get: {
          tags: ["Discovery"],
          operationId: "listChains",
          summary: "List supported EVM chains (ethereum, base, arbitrum, optimism, xlayer)",
          responses: {
            "200": {
              description: "Supported EVM chains catalog",
              content: { "application/json": { schema: { type: "object" } } }
            }
          }
        }
      },
      "/.well-known/x402": {
        get: {
          tags: ["Discovery"],
          operationId: "getX402Discovery",
          summary: "x402 payment discovery document with Bazaar extension schemas",
          responses: {
            "200": {
              description: "x402 discovery metadata",
              content: { "application/json": { schema: { type: "object" } } }
            }
          }
        }
      },
      "/openapi.json": {
        get: {
          tags: ["Discovery"],
          operationId: "getOpenApiSpec",
          summary: "OpenAPI 3.1.0 machine-readable specification",
          responses: {
            "200": {
              description: "OpenAPI specification JSON",
              content: { "application/json": { schema: { type: "object" } } }
            }
          }
        }
      },
      "/.well-known/mcp/server-card.json": {
        get: {
          tags: ["Discovery", "MCP"],
          operationId: "getMcpServerCard",
          summary: "MCP Server Card for Streamable HTTP client auto-discovery",
          responses: {
            "200": {
              description: "MCP Server Card JSON",
              content: { "application/json": { schema: { type: "object" } } }
            }
          }
        }
      },
      "/v1/risk/preview": {
        post: {
          tags: ["Token Risk"],
          operationId: "analyzeTokenRiskPreview",
          summary: "Free multi-chain token risk summary (0-100 risk score, proxy flag, ERC-20 metadata, top 1 finding)",
          description: "Queries live EVM JSON-RPC for bytecode, EIP-1967 proxy slots, and ERC-20 metadata, returning a free risk score summary without requiring payment.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RiskRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Preview risk summary and top 1 redacted finding",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/PreviewRiskResponse" }
                }
              }
            },
            "400": { description: "Invalid chain or EVM address" },
            "502": { description: "Upstream EVM RPC node unreachable or returned an error" }
          }
        }
      },
      [FULL_RISK_PATH]: {
        post: {
          tags: ["Token Risk"],
          operationId: "analyzeTokenRiskFull",
          summary: `Full multi-chain EVM token & bytecode risk report ($${fullRiskUsdc} USDC via x402)`,
          description: FULL_RISK_DESCRIPTION,
          "x-payment-info": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            priceAtomic: config.priceRiskFullAtomic,
            priceUsdc: fullRiskUsdc
          },
          parameters: [...X402_HEADER_PARAMS],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RiskRequest" },
                example: fullRiskBazaar.info.input.body
              }
            }
          },
          responses: {
            "200": {
              description: "Complete real-time RPC & bytecode risk report with x402 settlement receipt",
              headers: {
                "X-PAYMENT-RESPONSE": {
                  description: "Base64-encoded JSON settlement receipt",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/FullRiskResponse" },
                  example: fullRiskBazaar.info.output.example
                }
              }
            },
            "402": {
              description: "Payment Required - x402 Base USDC payment requirements with Bazaar extension metadata",
              headers: {
                "PAYMENT-REQUIRED": {
                  description: "Base64-encoded x402 payment requirements JSON",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/X402PaymentRequired" }
                }
              }
            },
            "400": { description: "Invalid chain or EVM address" },
            "502": { description: "Upstream EVM RPC node unreachable or returned an error" }
          }
        }
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          operationId: "postMcpJsonRpc",
          summary: "Streamable HTTP MCP JSON-RPC 2.0 endpoint",
          description: "Handles MCP JSON-RPC 2.0 requests (initialize, ping, tools/list, tools/call) over Streamable HTTP.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/JsonRpcRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "JSON-RPC 2.0 response payload",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/JsonRpcResponse" }
                }
              }
            },
            "202": { description: "Accepted JSON-RPC notification with no response body" },
            "400": { description: "Malformed JSON-RPC request body" }
          }
        }
      }
    },
    components: {
      securitySchemes: {
        x402Payment: {
          type: "apiKey",
          in: "header",
          name: "X-PAYMENT",
          description: "Base64-encoded x402 Base USDC payment authorization"
        }
      },
      schemas: {
        RiskRequest: {
          type: "object",
          required: ["chain", "address"],
          properties: {
            chain: { type: "string", enum: ["ethereum", "base", "arbitrum", "optimism", "xlayer"] },
            address: { type: "string", pattern: "^0x[a-fA-F0-9]{40}$" }
          }
        },
        PreviewRiskResponse: {
          type: "object",
          required: ["chain", "chainId", "address", "isContract", "isProxy", "riskScore", "safetyScore", "riskLevel", "summary", "analyzedAt"],
          properties: {
            chain: { type: "string" },
            chainId: { type: "integer" },
            caip2: { type: "string" },
            address: { type: "string" },
            isContract: { type: "boolean" },
            isProxy: { type: "boolean" },
            token: { type: "object" },
            riskScore: { type: "integer", minimum: 0, maximum: 100 },
            safetyScore: { type: "integer", minimum: 0, maximum: 100 },
            riskLevel: { type: "string", enum: ["low", "medium", "high", "critical"] },
            summary: { type: "object" },
            sampleFinding: { type: ["object", "null"] },
            redactedFindingsCount: { type: "integer", minimum: 0 },
            analyzedAt: { type: "string", format: "date-time" },
            upgrade: { type: "object" }
          }
        },
        FullRiskResponse: {
          type: "object",
          required: ["endpoint", "chain", "chainId", "address", "isContract", "riskScore", "safetyScore", "riskLevel", "actionableLabels", "token", "proxy", "bytecode", "summary", "findings", "recommendations", "analyzedAt", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            chain: { type: "string" },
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
        },
        X402PaymentRequired: {
          type: "object",
          required: ["x402Version", "error", "accepts", "extensions"],
          properties: {
            x402Version: { type: "integer" },
            error: { type: "string" },
            resource: { type: "object" },
            accepts: { type: "array", items: { type: "object" } },
            extensions: { type: "object" }
          }
        },
        JsonRpcRequest: {
          type: "object",
          required: ["jsonrpc", "method"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "number", "null"] },
            method: { type: "string" },
            params: { type: "object" }
          }
        },
        JsonRpcResponse: {
          type: "object",
          required: ["jsonrpc", "id"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "number", "null"] },
            result: { type: "object" },
            error: { type: "object" }
          }
        }
      }
    }
  };
}
