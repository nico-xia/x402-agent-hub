import { formatUsdcFromAtomic, type AppConfig } from "./config.ts";
import { buildBazaarExtension, ROUTE_DESCRIPTIONS, SERVICE_VERSION } from "./x402/protocol.ts";

const X402_HEADER_PARAMS = [
  {
    name: "X-PAYMENT",
    in: "header",
    required: false,
    description: "Base64-encoded x402 payment payload signed for Base USDC settlement.",
    schema: { type: "string" }
  },
  {
    name: "PAYMENT-SIGNATURE",
    in: "header",
    required: false,
    description: "Alternative x402 v2 payment signature header.",
    schema: { type: "string" }
  }
];

export function buildOpenApiDocument(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const yieldsUsdc = formatUsdcFromAtomic(config.priceYieldsTopAtomic);
  const pricesUsdc = formatUsdcFromAtomic(config.pricePricesAtomic);
  const yieldsBazaar = buildBazaarExtension("yields");
  const pricesBazaar = buildBazaarExtension("prices");

  return {
    openapi: "3.1.0",
    info: {
      title: "x402-defi-pulse",
      version: SERVICE_VERSION,
      summary: "Real-time DeFi yields, multi-chain token prices, and Ethereum/Base gas telemetry with $0.01 Base USDC x402 micropayments",
      description:
        "Zero-dependency edge DeFi data API providing free Ethereum & Base gas previews plus $0.01 Base USDC x402-gated DeFiLlama top yield pools and multi-chain token prices.",
      license: {
        name: "MIT",
        identifier: "MIT"
      }
    },
    servers: [
      {
        url: normalizedBase,
        description: "Active x402-defi-pulse deployment"
      }
    ],
    tags: [
      { name: "Discovery", description: "Health, x402 metadata, and OpenAPI endpoints" },
      { name: "Free", description: "Zero-cost Ethereum and Base gas telemetry" },
      { name: "Paid (x402)", description: "Base USDC micropayment-gated DeFiLlama yields and prices" },
      { name: "MCP", description: "Streamable HTTP Model Context Protocol endpoint" }
    ],
    paths: {
      "/health": {
        get: {
          tags: ["Discovery"],
          operationId: "getHealth",
          summary: "Service health, cache status, and x402 payment configuration",
          responses: {
            "200": { description: "Service health payload" }
          }
        }
      },
      "/v1/gas/preview": {
        get: {
          tags: ["Free"],
          operationId: "getGasPreview",
          summary: "Free live Ethereum & Base gas price preview in Gwei",
          responses: {
            "200": {
              description: "Current Ethereum and Base gas prices in Gwei and wei",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/GasPreviewResponse" }
                }
              }
            }
          }
        }
      },
      "/v1/yields/top": {
        get: {
          tags: ["Paid (x402)"],
          operationId: "getTopYields",
          summary: `Top DeFiLlama yield pools sorted by APY ($${yieldsUsdc} Base USDC)`,
          description: ROUTE_DESCRIPTIONS.yields,
          "x-payment": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            amount: config.priceYieldsTopAtomic,
            maxAmountRequired: config.priceYieldsTopAtomic,
            priceUsdc: yieldsUsdc,
            payTo: config.payTo
          },
          "x-bazaar": yieldsBazaar,
          parameters: [
            ...X402_HEADER_PARAMS,
            {
              name: "chain",
              in: "query",
              required: false,
              description: "Filter pools by chain name (e.g. Base, Ethereum, Arbitrum, Solana).",
              schema: { type: "string" }
            },
            {
              name: "stablecoinOnly",
              in: "query",
              required: false,
              description: "Set to true or 1 to return only stablecoin pools.",
              schema: { type: "boolean" }
            },
            {
              name: "minTvlUsd",
              in: "query",
              required: false,
              description: "Minimum pool TVL in USD.",
              schema: { type: "number", minimum: 0 }
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of pools to return (1-100, default 20).",
              schema: { type: "integer", minimum: 1, maximum: 100 }
            }
          ],
          responses: {
            "200": {
              description: "Top yield pools sorted by APY with payment receipt",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/YieldsResponse" }
                }
              }
            },
            "402": {
              description: "x402 v2 payment required",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/X402PaymentRequired" }
                }
              }
            }
          }
        }
      },
      "/v1/prices": {
        get: {
          tags: ["Paid (x402)"],
          operationId: "getPrices",
          summary: `Real-time multi-chain token USD prices via DeFiLlama ($${pricesUsdc} Base USDC)`,
          description: ROUTE_DESCRIPTIONS.prices,
          "x-payment": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            amount: config.pricePricesAtomic,
            maxAmountRequired: config.pricePricesAtomic,
            priceUsdc: pricesUsdc,
            payTo: config.payTo
          },
          "x-bazaar": pricesBazaar,
          parameters: [
            ...X402_HEADER_PARAMS,
            {
              name: "coins",
              in: "query",
              required: false,
              description: "Comma-separated token aliases (ETH,BTC,USDC,SOL,XLM,OKB) or chain:0x... addresses.",
              schema: { type: "string" }
            }
          ],
          responses: {
            "200": {
              description: "Live multi-chain token USD prices with payment receipt",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/PricesResponse" }
                }
              }
            },
            "402": {
              description: "x402 v2 payment required",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/X402PaymentRequired" }
                }
              }
            }
          }
        }
      }
    },
    components: {
      schemas: {
        GasPreviewResponse: {
          type: "object",
          required: ["generatedAt", "chains"],
          properties: {
            generatedAt: { type: "string", format: "date-time" },
            chains: { type: "object" },
            upgrade: { type: "object" }
          }
        },
        YieldsResponse: {
          type: "object",
          required: ["endpoint", "generatedAt", "source", "totalMatched", "items", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            filter: { type: "object" },
            generatedAt: { type: "string", format: "date-time" },
            source: { type: "string" },
            cached: { type: "boolean" },
            totalPoolsScanned: { type: "integer" },
            totalMatched: { type: "integer" },
            items: { type: "array", items: { type: "object" } },
            paymentReceipt: { type: "object" }
          }
        },
        PricesResponse: {
          type: "object",
          required: ["endpoint", "generatedAt", "source", "foundCount", "prices", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            generatedAt: { type: "string", format: "date-time" },
            source: { type: "string" },
            cached: { type: "boolean" },
            requested: { type: "array", items: { type: "string" } },
            resolvedKeys: { type: "array", items: { type: "string" } },
            foundCount: { type: "integer" },
            prices: { type: "array", items: { type: "object" } },
            pricesByInput: { type: "object" },
            paymentReceipt: { type: "object" }
          }
        },
        X402PaymentRequired: {
          type: "object",
          required: ["x402Version", "error", "resource", "accepts"],
          properties: {
            x402Version: { type: "integer" },
            error: { type: "string" },
            resource: { type: "object" },
            accepts: { type: "array", items: { type: "object" } },
            extensions: { type: "object" }
          }
        }
      }
    }
  };
}
