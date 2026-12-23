import type {
  ChainGasPrice,
  FetchLike,
  GasPreviewResult,
  PriceItem,
  PricesQueryResult,
  YieldPoolItem,
  YieldsFilterQuery,
  YieldsQueryResult
} from "../types.ts";

export const DEFILLAMA_YIELDS_URL = "https://yields.llama.fi/pools";
export const DEFILLAMA_COINS_BASE_URL = "https://coins.llama.fi/prices/current";

export const DEFAULT_PRICE_COINS = ["ETH", "BTC", "USDC", "SOL", "XLM", "OKB"];

export const COIN_ALIAS_MAP: Record<string, string> = {
  ETH: "coingecko:ethereum",
  BTC: "coingecko:bitcoin",
  USDC: "coingecko:usd-coin",
  USDT: "coingecko:tether",
  SOL: "coingecko:solana",
  XLM: "coingecko:stellar",
  OKB: "coingecko:okb",
  WBTC: "coingecko:wrapped-bitcoin",
  WETH: "coingecko:weth",
  ARB: "coingecko:arbitrum",
  OP: "coingecko:optimism",
  DAI: "coingecko:dai",
  AVAX: "coingecko:avalanche-2",
  LINK: "coingecko:chainlink",
  UNI: "coingecko:uniswap",
  AAVE: "coingecko:aave",
  POL: "coingecko:polygon-ecosystem-token",
  MATIC: "coingecko:polygon-ecosystem-token"
};

export interface DeFiPulseOptions {
  rpcUrls: {
    ethereum: string;
    base: string;
  };
  yieldsCacheTtlMs?: number;
  pricesCacheTtlMs?: number;
  upstreamTimeoutMs?: number;
  fetchFn?: FetchLike;
}

interface RawLlamaPool {
  pool?: unknown;
  chain?: unknown;
  project?: unknown;
  symbol?: unknown;
  tvlUsd?: unknown;
  apy?: unknown;
  apyBase?: unknown;
  apyReward?: unknown;
  stablecoin?: unknown;
  ilRisk?: unknown;
  exposure?: unknown;
  poolMeta?: unknown;
}

interface RawLlamaCoin {
  decimals?: unknown;
  price?: unknown;
  symbol?: unknown;
  timestamp?: unknown;
  confidence?: unknown;
}

function roundNumber(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function weiHexToGwei(hex: string): { wei: string; gwei: number } {
  const normalized = hex.trim();
  if (!/^0x[0-9a-fA-F]+$/.test(normalized)) {
    throw new Error(`Invalid hex gas price: ${hex}`);
  }
  const weiBigInt = BigInt(normalized);
  // Convert with 6 decimal places of precision, then round to 4
  const microGwei = (weiBigInt * 1_000_000n) / 1_000_000_000n;
  const gwei = roundNumber(Number(microGwei) / 1_000_000, 4);
  return { wei: weiBigInt.toString(10), gwei };
}

export function resolveCoinIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.includes(":")) {
    const colonIdx = trimmed.indexOf(":");
    const prefix = trimmed.slice(0, colonIdx).toLowerCase();
    const rest = trimmed.slice(colonIdx + 1);
    return `${prefix}:${rest}`;
  }
  const upper = trimmed.toUpperCase();
  return COIN_ALIAS_MAP[upper] ?? `coingecko:${trimmed.toLowerCase()}`;
}

export function parseCoinsParam(raw?: string | string[]): string[] {
  if (!raw) return [...DEFAULT_PRICE_COINS];
  const parts = Array.isArray(raw) ? raw : raw.split(",");
  const cleaned = parts
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 30);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_PRICE_COINS];
}

function normalizePool(raw: RawLlamaPool): YieldPoolItem | null {
  const pool = typeof raw.pool === "string" ? raw.pool : "";
  const chain = typeof raw.chain === "string" ? raw.chain : "";
  const project = typeof raw.project === "string" ? raw.project : "";
  const symbol = typeof raw.symbol === "string" ? raw.symbol : "";
  const tvlUsd = typeof raw.tvlUsd === "number" && Number.isFinite(raw.tvlUsd) ? raw.tvlUsd : NaN;
  const apy = typeof raw.apy === "number" && Number.isFinite(raw.apy) ? raw.apy : NaN;

  if (!pool || !chain || !project || !symbol || !Number.isFinite(tvlUsd) || tvlUsd < 0 || !Number.isFinite(apy)) {
    return null;
  }

  return {
    pool,
    chain,
    project,
    symbol,
    tvlUsd: Math.round(tvlUsd),
    apy: roundNumber(apy, 4),
    apyBase: typeof raw.apyBase === "number" && Number.isFinite(raw.apyBase) ? roundNumber(raw.apyBase, 4) : null,
    apyReward: typeof raw.apyReward === "number" && Number.isFinite(raw.apyReward) ? roundNumber(raw.apyReward, 4) : null,
    stablecoin: Boolean(raw.stablecoin),
    ilRisk: typeof raw.ilRisk === "string" ? raw.ilRisk : null,
    exposure: typeof raw.exposure === "string" ? raw.exposure : null,
    poolMeta: typeof raw.poolMeta === "string" ? raw.poolMeta : null
  };
}

export class DeFiPulseEngine {
  private readonly rpcUrls: { ethereum: string; base: string };
  private readonly yieldsCacheTtlMs: number;
  private readonly pricesCacheTtlMs: number;
  private readonly upstreamTimeoutMs: number;
  private readonly fetchFn: FetchLike;

  private yieldsCache: { pools: YieldPoolItem[]; fetchedAt: number } | null = null;
  private readonly pricesCache = new Map<string, { coins: Record<string, RawLlamaCoin>; fetchedAt: number }>();

  constructor(options: DeFiPulseOptions) {
    this.rpcUrls = options.rpcUrls;
    this.yieldsCacheTtlMs = options.yieldsCacheTtlMs ?? 180_000;
    this.pricesCacheTtlMs = options.pricesCacheTtlMs ?? 30_000;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? 12_000;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  getCacheStatus(): {
    yieldsCached: boolean;
    yieldsPoolCount: number;
    yieldsAgeMs: number | null;
    pricesCacheEntries: number;
  } {
    const now = Date.now();
    const yieldsFresh = Boolean(this.yieldsCache && now - this.yieldsCache.fetchedAt < this.yieldsCacheTtlMs);
    return {
      yieldsCached: yieldsFresh,
      yieldsPoolCount: this.yieldsCache?.pools.length ?? 0,
      yieldsAgeMs: this.yieldsCache ? now - this.yieldsCache.fetchedAt : null,
      pricesCacheEntries: this.pricesCache.size
    };
  }

  private async fetchChainGas(
    chain: "ethereum" | "base",
    chainId: number,
    caip2: string,
    rpcUrls: string[]
  ): Promise<ChainGasPrice> {
    let lastError = "All RPC endpoints failed";
    for (const rpcUrl of rpcUrls) {
      try {
        const res = await this.fetchFn(rpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_gasPrice",
            params: []
          }),
          signal: AbortSignal.timeout(this.upstreamTimeoutMs)
        });

        if (!res.ok) {
          lastError = `RPC HTTP ${res.status}`;
          continue;
        }

        const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
        if (json.error) {
          lastError = json.error.message || "JSON-RPC error";
          continue;
        }
        if (typeof json.result !== "string") {
          lastError = "Missing hex result from eth_gasPrice";
          continue;
        }

        const { wei, gwei } = weiHexToGwei(json.result);
        return {
          chain,
          chainId,
          caip2,
          rpcUrl,
          gasPriceWei: wei,
          gasPriceHex: json.result,
          gasPriceGwei: gwei,
          status: "ok"
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      chain,
      chainId,
      caip2,
      rpcUrl: rpcUrls[0],
      gasPriceWei: null,
      gasPriceHex: null,
      gasPriceGwei: null,
      status: "error",
      error: lastError
    };
  }

  async getGasPreview(): Promise<GasPreviewResult> {
    const ethRpcs = Array.from(new Set([this.rpcUrls.ethereum, "https://eth.llamarpc.com", "https://rpc.ankr.com/eth"]));
    const baseRpcs = Array.from(new Set([this.rpcUrls.base, "https://base.llamarpc.com", "https://mainnet.base.org"]));
    const [ethereum, base] = await Promise.all([
      this.fetchChainGas("ethereum", 1, "eip155:1", ethRpcs),
      this.fetchChainGas("base", 8453, "eip155:8453", baseRpcs)
    ]);
    return {
      generatedAt: new Date().toISOString(),
      chains: {
        ethereum,
        base
      }
    };
  }

  private async loadYieldPools(): Promise<{ pools: YieldPoolItem[]; cached: boolean }> {
    const now = Date.now();
    if (this.yieldsCache && now - this.yieldsCache.fetchedAt < this.yieldsCacheTtlMs) {
      return { pools: this.yieldsCache.pools, cached: true };
    }

    const res = await this.fetchFn(DEFILLAMA_YIELDS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(this.upstreamTimeoutMs)
    });

    if (!res.ok) {
      if (this.yieldsCache) {
        return { pools: this.yieldsCache.pools, cached: true };
      }
      throw new Error(`DeFiLlama yields upstream failed (HTTP ${res.status})`);
    }

    const json = (await res.json()) as { data?: RawLlamaPool[] };
    const rawList = Array.isArray(json.data) ? json.data : [];
    const pools: YieldPoolItem[] = [];
    for (const raw of rawList) {
      const normalized = normalizePool(raw);
      if (normalized) pools.push(normalized);
    }

    this.yieldsCache = { pools, fetchedAt: now };
    return { pools, cached: false };
  }

  async getTopYields(filter: YieldsFilterQuery = {}): Promise<YieldsQueryResult> {
    const { pools, cached } = await this.loadYieldPools();

    const chainNeedle = filter.chain?.trim().toLowerCase();
    const stablecoinOnly = Boolean(filter.stablecoinOnly);
    const minTvlUsd = typeof filter.minTvlUsd === "number" && Number.isFinite(filter.minTvlUsd) && filter.minTvlUsd >= 0
      ? filter.minTvlUsd
      : 0;
    const limit = typeof filter.limit === "number" && Number.isFinite(filter.limit)
      ? Math.max(1, Math.min(100, Math.floor(filter.limit)))
      : 20;

    const matched = pools.filter((item) => {
      if (chainNeedle && item.chain.toLowerCase() !== chainNeedle) return false;
      if (stablecoinOnly && !item.stablecoin) return false;
      if (item.tvlUsd < minTvlUsd) return false;
      return true;
    });

    matched.sort((a, b) => {
      if (b.apy !== a.apy) return b.apy - a.apy;
      return b.tvlUsd - a.tvlUsd;
    });

    return {
      generatedAt: new Date().toISOString(),
      source: "defillama-yields",
      cached,
      totalPoolsScanned: pools.length,
      totalMatched: matched.length,
      items: matched.slice(0, limit)
    };
  }

  async getPrices(rawCoins?: string | string[]): Promise<PricesQueryResult> {
    const requested = parseCoinsParam(rawCoins);
    const resolvedPairs = requested.map((input) => ({
      input,
      coinKey: resolveCoinIdentifier(input)
    }));
    const uniqueKeys = Array.from(new Set(resolvedPairs.map((p) => p.coinKey)));
    const cacheKey = uniqueKeys.join(",");

    const now = Date.now();
    const existing = this.pricesCache.get(cacheKey);
    let coinsMap: Record<string, RawLlamaCoin>;
    let cached = false;

    if (existing && now - existing.fetchedAt < this.pricesCacheTtlMs) {
      coinsMap = existing.coins;
      cached = true;
    } else {
      const encodedPath = uniqueKeys.map((k) => encodeURIComponent(k)).join(",");
      const url = `${DEFILLAMA_COINS_BASE_URL}/${encodedPath}`;
      const res = await this.fetchFn(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(this.upstreamTimeoutMs)
      });

      if (!res.ok) {
        if (existing) {
          coinsMap = existing.coins;
          cached = true;
        } else {
          throw new Error(`DeFiLlama coins upstream failed (HTTP ${res.status})`);
        }
      } else {
        const json = (await res.json()) as { coins?: Record<string, RawLlamaCoin> };
        coinsMap = json.coins && typeof json.coins === "object" ? json.coins : {};
        if (this.pricesCache.size >= 100) {
          const oldestKey = this.pricesCache.keys().next().value;
          if (oldestKey !== undefined) this.pricesCache.delete(oldestKey);
        }
        this.pricesCache.set(cacheKey, { coins: coinsMap, fetchedAt: now });
      }
    }

    const prices: PriceItem[] = [];
    const pricesByInput: Record<string, PriceItem> = {};

    for (const pair of resolvedPairs) {
      const raw = coinsMap[pair.coinKey];
      if (!raw || typeof raw.price !== "number" || !Number.isFinite(raw.price)) continue;
      const item: PriceItem = {
        input: pair.input,
        coinKey: pair.coinKey,
        symbol: typeof raw.symbol === "string" ? raw.symbol : pair.input.toUpperCase(),
        priceUsd: raw.price,
        decimals: typeof raw.decimals === "number" ? raw.decimals : null,
        timestamp: typeof raw.timestamp === "number" ? raw.timestamp : Math.floor(now / 1000),
        confidence: typeof raw.confidence === "number" ? raw.confidence : null
      };
      prices.push(item);
      pricesByInput[pair.input] = item;
    }

    return {
      generatedAt: new Date().toISOString(),
      source: "defillama-coins",
      cached,
      requested,
      resolvedKeys: uniqueKeys,
      foundCount: prices.length,
      prices,
      pricesByInput
    };
  }
}
