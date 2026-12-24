export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface OutcomeProbability {
  outcome: string;
  probability: number;
  probabilityPct: number;
}

export interface ArbitrageSignal {
  impliedDeviation: number;
  hasSpreadSignal: boolean;
  signal: "overpriced_book" | "underpriced_book" | "wide_spread" | "balanced";
}

export interface PolymarketMarketItem {
  id: string;
  slug: string;
  question: string;
  url: string;
  category: string | null;
  endDate: string | null;
  active: boolean;
  closed: boolean;
  outcomes: OutcomeProbability[];
  leadingOutcome: string | null;
  leadingProbability: number | null;
  impliedSum: number;
  volume24h: number;
  totalVolume: number;
  liquidity: number;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  lastTradePrice: number | null;
  oneDayPriceChange: number | null;
  liquidityScore: number;
  arbitrageSignal: ArbitrageSignal;
}

export interface MarketsPreviewResult {
  generatedAt: string;
  source: "polymarket-gamma";
  cached: boolean;
  totalActiveScanned: number;
  items: PolymarketMarketItem[];
}

export type TrendingSortBy = "volume24h" | "liquidity" | "spread" | "impliedEdge";

export interface TrendingFilterQuery {
  limit?: number;
  minLiquidity?: number;
  minVolume24h?: number;
  sortBy?: TrendingSortBy;
}

export interface TrendingQueryResult {
  generatedAt: string;
  source: "polymarket-gamma";
  cached: boolean;
  totalMarketsScanned: number;
  totalMatched: number;
  items: PolymarketMarketItem[];
}

export interface SearchMarketsQuery {
  q?: string;
  limit?: number;
  minLiquidity?: number;
}

export interface SearchMarketsResult {
  generatedAt: string;
  source: "polymarket-gamma";
  cached: boolean;
  query: string;
  totalMarketsScanned: number;
  totalMatched: number;
  items: PolymarketMarketItem[];
}

export interface X402PaymentRequirements {
  scheme: "exact";
  network: string;
  amount: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {
    name: string;
    version: string;
    chainId: number;
    networkAlias: string;
    assetSymbol: string;
    assetDecimals: number;
  };
}

export interface X402BazaarExtension {
  info: {
    input: {
      type: "http";
      method: "GET" | "POST";
      queryParams?: Record<string, unknown>;
      bodyType?: "json";
      body?: Record<string, unknown>;
    };
    output: {
      type: "json";
      example: Record<string, unknown>;
    };
  };
  schema: Record<string, unknown>;
}

export interface X402Extensions {
  bazaar?: X402BazaarExtension;
}

export interface X402DiscoveryDocument {
  x402Version: number;
  service: {
    name: string;
    version: string;
    description: string;
    iconUrl?: string;
    openapiUrl?: string;
    mcpEndpoint?: string;
    mcpServerCardUrl?: string;
  };
  payment: {
    scheme: "exact";
    payTo: string;
    network: string;
    networkAlias: string;
    chainId: number;
    asset: string;
    assetSymbol: string;
    assetDecimals: number;
    facilitatorUrl: string;
  };
  resources: Array<{
    path: string;
    method: "GET" | "POST";
    priceAtomic: string;
    priceUsdc: string;
    description: string;
    accepts: X402PaymentRequirements[];
    extensions: X402Extensions;
  }>;
}

export interface X402PaymentPayload {
  x402Version?: number;
  scheme: string;
  network: string;
  payload: Record<string, unknown>;
}

export interface X402VerificationResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  payer?: string;
  txHash?: string;
  network?: string;
  settled?: boolean;
}
