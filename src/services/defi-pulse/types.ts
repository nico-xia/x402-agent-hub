export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ChainGasPrice {
  chain: "ethereum" | "base";
  chainId: number;
  caip2: string;
  rpcUrl: string;
  gasPriceWei: string | null;
  gasPriceHex: string | null;
  gasPriceGwei: number | null;
  status: "ok" | "error";
  error?: string;
}

export interface GasPreviewResult {
  generatedAt: string;
  chains: {
    ethereum: ChainGasPrice;
    base: ChainGasPrice;
  };
}

export interface YieldsFilterQuery {
  chain?: string;
  stablecoinOnly?: boolean;
  minTvlUsd?: number;
  limit?: number;
}

export interface YieldPoolItem {
  pool: string;
  chain: string;
  project: string;
  symbol: string;
  tvlUsd: number;
  apy: number;
  apyBase: number | null;
  apyReward: number | null;
  stablecoin: boolean;
  ilRisk: string | null;
  exposure: string | null;
  poolMeta: string | null;
}

export interface YieldsQueryResult {
  generatedAt: string;
  source: "defillama-yields";
  cached: boolean;
  totalPoolsScanned: number;
  totalMatched: number;
  items: YieldPoolItem[];
}

export interface PriceItem {
  input: string;
  coinKey: string;
  symbol: string;
  priceUsd: number;
  decimals: number | null;
  timestamp: number;
  confidence: number | null;
}

export interface PricesQueryResult {
  generatedAt: string;
  source: "defillama-coins";
  cached: boolean;
  requested: string[];
  resolvedKeys: string[];
  foundCount: number;
  prices: PriceItem[];
  pricesByInput: Record<string, PriceItem>;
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
