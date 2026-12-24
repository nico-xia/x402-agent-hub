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
  const trendingUsdc = formatUsdcFromAtomic(config.priceTrendingAtomic);
  const searchUsdc = formatUsdcFromAtomic(config.priceSearchAtomic);
  const trendingBazaar = buildBazaarExtension("trending");
  const searchBazaar = buildBazaarExtension("search");

  return {
    openapi: "3.1.0",
    info: {
      title: "x402-polymarket-intel",
      version: SERVICE_VERSION,
      summary: "Real-time Polymarket prediction market probabilities, volume, liquidity, and arbitrage signals with $0.01 Base USDC x402 micropayments",
      description:
        "Zero-dependency edge Polymarket intelligence API providing free top-3 market previews plus $0.01 Base USDC x402-gated trending markets and keyword search with implied probability sum and spread arbitrage signals.",
      license: {
        name: "MIT",
        identifier: "MIT"
      }
    },
    servers: [
      {
        url: normalizedBase,
        description: "Active x402-polymarket-intel deployment"
      }
    ],
    tags: [
      { name: "Discovery", description: "Health, x402 metadata, and OpenAPI endpoints" },
      { name: "Free", description: "Zero-cost top-3 Polymarket market preview" },
      { name: "Paid (x402)", description: "Base USDC micropayment-gated Polymarket trending and search endpoints" },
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
      "/v1/markets/preview": {
        get: {
          tags: ["Free"],
          operationId: "getMarketsPreview",
          summary: "Free top-3 active Polymarket prediction markets by 24h volume with parsed win probabilities",
          responses: {
            "200": {
              description: "Top 3 active Polymarket markets sorted by 24h volume",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/MarketsPreviewResponse" }
                }
              }
            }
          }
        }
      },
      "/v1/markets/trending": {
        get: {
          tags: ["Paid (x402)"],
          operationId: "getTrendingMarkets",
          summary: `Trending Polymarket prediction markets with impliedSum & spread arbitrage signals ($${trendingUsdc} Base USDC)`,
          description: ROUTE_DESCRIPTIONS.trending,
          "x-payment": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            amount: config.priceTrendingAtomic,
            maxAmountRequired: config.priceTrendingAtomic,
            priceUsdc: trendingUsdc,
            payTo: config.payTo
          },
          "x-bazaar": trendingBazaar,
          parameters: [
            ...X402_HEADER_PARAMS,
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of markets to return (1-100, default 20).",
              schema: { type: "integer", minimum: 1, maximum: 100 }
            },
            {
              name: "minLiquidity",
              in: "query",
              required: false,
              description: "Minimum market liquidity in USD.",
              schema: { type: "number", minimum: 0 }
            },
            {
              name: "minVolume24h",
              in: "query",
              required: false,
              description: "Minimum 24-hour trading volume in USD.",
              schema: { type: "number", minimum: 0 }
            },
            {
              name: "sortBy",
              in: "query",
              required: false,
              description: "Sort field: volume24h (default), liquidity, spread, or impliedEdge.",
              schema: { type: "string", enum: ["volume24h", "liquidity", "spread", "impliedEdge"] }
            }
          ],
          responses: {
            "200": {
              description: "Filtered trending Polymarket markets with arbitrage signals and payment receipt",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TrendingMarketsResponse" }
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
      "/v1/markets/search": {
        get: {
          tags: ["Paid (x402)"],
          operationId: "searchMarkets",
          summary: `Keyword search active Polymarket markets with implied probabilities & liquidity scores ($${searchUsdc} Base USDC)`,
          description: ROUTE_DESCRIPTIONS.search,
          "x-payment": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            amount: config.priceSearchAtomic,
            maxAmountRequired: config.priceSearchAtomic,
            priceUsdc: searchUsdc,
            payTo: config.payTo
          },
          "x-bazaar": searchBazaar,
          parameters: [
            ...X402_HEADER_PARAMS,
            {
              name: "q",
              in: "query",
              required: false,
              description: "Keyword query to search active Polymarket markets (e.g. bitcoin, fed, ethereum).",
              schema: { type: "string" }
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of markets to return (1-100, default 20).",
              schema: { type: "integer", minimum: 1, maximum: 100 }
            },
            {
              name: "minLiquidity",
              in: "query",
              required: false,
              description: "Minimum market liquidity in USD.",
              schema: { type: "number", minimum: 0 }
            }
          ],
          responses: {
            "200": {
              description: "Matching active Polymarket markets with implied probabilities, liquidity scores, and payment receipt",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/SearchMarketsResponse" }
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
        MarketsPreviewResponse: {
          type: "object",
          required: ["generatedAt", "source", "totalActiveScanned", "items"],
          properties: {
            generatedAt: { type: "string", format: "date-time" },
            source: { type: "string" },
            cached: { type: "boolean" },
            totalActiveScanned: { type: "integer" },
            items: { type: "array", items: { type: "object" } },
            upgrade: { type: "object" }
          }
        },
        TrendingMarketsResponse: {
          type: "object",
          required: ["endpoint", "generatedAt", "source", "totalMatched", "items", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            filter: { type: "object" },
            generatedAt: { type: "string", format: "date-time" },
            source: { type: "string" },
            cached: { type: "boolean" },
            totalMarketsScanned: { type: "integer" },
            totalMatched: { type: "integer" },
            items: { type: "array", items: { type: "object" } },
            paymentReceipt: { type: "object" }
          }
        },
        SearchMarketsResponse: {
          type: "object",
          required: ["endpoint", "query", "generatedAt", "source", "totalMatched", "items", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            query: { type: "string" },
            generatedAt: { type: "string", format: "date-time" },
            source: { type: "string" },
            cached: { type: "boolean" },
            totalMarketsScanned: { type: "integer" },
            totalMatched: { type: "integer" },
            items: { type: "array", items: { type: "object" } },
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
