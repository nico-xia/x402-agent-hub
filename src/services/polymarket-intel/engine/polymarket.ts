import type {
  ArbitrageSignal,
  FetchLike,
  MarketsPreviewResult,
  OutcomeProbability,
  PolymarketMarketItem,
  SearchMarketsQuery,
  SearchMarketsResult,
  TrendingFilterQuery,
  TrendingQueryResult,
  TrendingSortBy
} from "../types.ts";

export const POLYMARKET_GAMMA_MARKETS_PATH = "/markets";

export interface PolymarketIntelOptions {
  gammaApiBaseUrl?: string;
  marketsCacheTtlMs?: number;
  upstreamTimeoutMs?: number;
  fetchFn?: FetchLike;
}

interface RawGammaMarket {
  id?: unknown;
  slug?: unknown;
  question?: unknown;
  description?: unknown;
  category?: unknown;
  endDate?: unknown;
  active?: unknown;
  closed?: unknown;
  outcomes?: unknown;
  outcomePrices?: unknown;
  volume24hr?: unknown;
  volumeNum?: unknown;
  volume?: unknown;
  liquidityNum?: unknown;
  liquidity?: unknown;
  bestBid?: unknown;
  bestAsk?: unknown;
  spread?: unknown;
  lastTradePrice?: unknown;
  oneDayPriceChange?: unknown;
  events?: unknown;
}

function roundNumber(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function parseNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return trimmed.split(",").map((item) => item.trim()).filter(Boolean);
    }
  }
  return [];
}

export function computeLiquidityScore(liquidity: number, volume24h: number, spread: number | null): number {
  // Weighted log-scale score (0-100): liquidity (50 pts) + 24h volume (35 pts) + tight spread bonus (15 pts)
  const liqScore = liquidity > 0 ? Math.min(50, (Math.log10(liquidity + 1) / 6) * 50) : 0;
  const volScore = volume24h > 0 ? Math.min(35, (Math.log10(volume24h + 1) / 6) * 35) : 0;
  const spreadScore =
    spread === null ? 7.5 : spread <= 0.01 ? 15 : spread <= 0.03 ? 11 : spread <= 0.06 ? 6 : 2;
  return roundNumber(Math.max(0, Math.min(100, liqScore + volScore + spreadScore)), 1);
}

export function computeArbitrageSignal(impliedSum: number, spread: number | null): ArbitrageSignal {
  const impliedDeviation = roundNumber(impliedSum - 1, 4);
  const absDev = Math.abs(impliedDeviation);
  const wideSpread = spread !== null && spread >= 0.04;
  let signal: ArbitrageSignal["signal"] = "balanced";
  if (impliedDeviation >= 0.02) {
    signal = "overpriced_book";
  } else if (impliedDeviation <= -0.02) {
    signal = "underpriced_book";
  } else if (wideSpread) {
    signal = "wide_spread";
  }
  return {
    impliedDeviation,
    hasSpreadSignal: absDev >= 0.02 || wideSpread,
    signal
  };
}

function normalizeMarket(raw: RawGammaMarket): { item: PolymarketMarketItem; searchText: string } | null {
  const id = typeof raw.id === "string" || typeof raw.id === "number" ? String(raw.id) : "";
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  const slug = typeof raw.slug === "string" ? raw.slug.trim() : id;
  if (!id || !question) return null;

  const active = raw.active !== false;
  const closed = Boolean(raw.closed);
  if (!active || closed) return null;

  const outcomeNames = parseStringArray(raw.outcomes);
  const priceStrings = parseStringArray(raw.outcomePrices);
  const outcomes: OutcomeProbability[] = [];
  for (let i = 0; i < Math.min(outcomeNames.length, priceStrings.length); i++) {
    const prob = parseNumber(priceStrings[i]);
    if (prob === null || prob < 0 || prob > 1.5) continue;
    outcomes.push({
      outcome: outcomeNames[i],
      probability: roundNumber(prob, 4),
      probabilityPct: roundNumber(prob * 100, 2)
    });
  }

  const impliedSum = roundNumber(
    outcomes.reduce((acc, o) => acc + o.probability, 0),
    4
  );

  let leadingOutcome: string | null = null;
  let leadingProbability: number | null = null;
  for (const o of outcomes) {
    if (leadingProbability === null || o.probability > leadingProbability) {
      leadingOutcome = o.outcome;
      leadingProbability = o.probability;
    }
  }

  const volume24h = roundNumber(Math.max(0, parseNumber(raw.volume24hr) ?? 0), 2);
  const totalVolume = roundNumber(Math.max(0, parseNumber(raw.volumeNum) ?? parseNumber(raw.volume) ?? 0), 2);
  const liquidity = roundNumber(Math.max(0, parseNumber(raw.liquidityNum) ?? parseNumber(raw.liquidity) ?? 0), 2);
  const bestBid = parseNumber(raw.bestBid);
  const bestAsk = parseNumber(raw.bestAsk);
  const rawSpread = parseNumber(raw.spread);
  const spread =
    rawSpread !== null
      ? roundNumber(Math.max(0, rawSpread), 4)
      : bestBid !== null && bestAsk !== null && bestAsk >= bestBid
        ? roundNumber(bestAsk - bestBid, 4)
        : null;
  const lastTradePrice = parseNumber(raw.lastTradePrice);
  const oneDayPriceChange = parseNumber(raw.oneDayPriceChange);

  let category: string | null = typeof raw.category === "string" && raw.category.trim() ? raw.category.trim() : null;
  if (!category && Array.isArray(raw.events) && raw.events.length > 0) {
    const firstEvent = raw.events[0] as Record<string, unknown>;
    if (typeof firstEvent?.category === "string" && firstEvent.category.trim()) {
      category = firstEvent.category.trim();
    }
  }

  const description = typeof raw.description === "string" ? raw.description : "";
  const item: PolymarketMarketItem = {
    id,
    slug,
    question,
    url: `https://polymarket.com/market/${encodeURIComponent(slug)}`,
    category,
    endDate: typeof raw.endDate === "string" ? raw.endDate : null,
    active,
    closed,
    outcomes,
    leadingOutcome,
    leadingProbability,
    impliedSum,
    volume24h,
    totalVolume,
    liquidity,
    bestBid: bestBid !== null ? roundNumber(bestBid, 4) : null,
    bestAsk: bestAsk !== null ? roundNumber(bestAsk, 4) : null,
    spread,
    lastTradePrice: lastTradePrice !== null ? roundNumber(lastTradePrice, 4) : null,
    oneDayPriceChange: oneDayPriceChange !== null ? roundNumber(oneDayPriceChange, 4) : null,
    liquidityScore: computeLiquidityScore(liquidity, volume24h, spread),
    arbitrageSignal: computeArbitrageSignal(impliedSum, spread)
  };

  const searchText = [question, slug, category ?? "", description, ...outcomeNames].join(" ").toLowerCase();
  return { item, searchText };
}

interface CachedMarketRecord {
  item: PolymarketMarketItem;
  searchText: string;
}

export class PolymarketIntelEngine {
  private readonly gammaApiBaseUrl: string;
  private readonly marketsCacheTtlMs: number;
  private readonly upstreamTimeoutMs: number;
  private readonly fetchFn: FetchLike;

  private marketsCache: { records: CachedMarketRecord[]; fetchedAt: number } | null = null;

  constructor(options: PolymarketIntelOptions = {}) {
    this.gammaApiBaseUrl = (options.gammaApiBaseUrl ?? "https://gamma-api.polymarket.com").replace(/\/+$/, "");
    this.marketsCacheTtlMs = options.marketsCacheTtlMs ?? 60_000;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? 12_000;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  getCacheStatus(): {
    marketsCached: boolean;
    marketCount: number;
    ageMs: number | null;
  } {
    const now = Date.now();
    const fresh = Boolean(this.marketsCache && now - this.marketsCache.fetchedAt < this.marketsCacheTtlMs);
    return {
      marketsCached: fresh,
      marketCount: this.marketsCache?.records.length ?? 0,
      ageMs: this.marketsCache ? now - this.marketsCache.fetchedAt : null
    };
  }

  private async loadActiveMarkets(): Promise<{ records: CachedMarketRecord[]; cached: boolean }> {
    const now = Date.now();
    if (this.marketsCache && now - this.marketsCache.fetchedAt < this.marketsCacheTtlMs) {
      return { records: this.marketsCache.records, cached: true };
    }

    const url = `${this.gammaApiBaseUrl}${POLYMARKET_GAMMA_MARKETS_PATH}?active=true&closed=false&limit=200&order=volume24hr&ascending=false`;
    const res = await this.fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(this.upstreamTimeoutMs)
    });

    if (!res.ok) {
      if (this.marketsCache) {
        return { records: this.marketsCache.records, cached: true };
      }
      throw new Error(`Polymarket Gamma upstream failed (HTTP ${res.status})`);
    }

    const json = (await res.json()) as unknown;
    const rawList: RawGammaMarket[] = Array.isArray(json)
      ? (json as RawGammaMarket[])
      : json && typeof json === "object" && Array.isArray((json as { data?: unknown }).data)
        ? ((json as { data: RawGammaMarket[] }).data)
        : [];

    const records: CachedMarketRecord[] = [];
    for (const raw of rawList) {
      const normalized = normalizeMarket(raw);
      if (normalized) records.push(normalized);
    }

    this.marketsCache = { records, fetchedAt: now };
    return { records, cached: false };
  }

  async getMarketsPreview(): Promise<MarketsPreviewResult> {
    const { records, cached } = await this.loadActiveMarkets();
    const sorted = [...records]
      .map((r) => r.item)
      .sort((a, b) => b.volume24h - a.volume24h || b.liquidity - a.liquidity);

    return {
      generatedAt: new Date().toISOString(),
      source: "polymarket-gamma",
      cached,
      totalActiveScanned: records.length,
      items: sorted.slice(0, 3)
    };
  }

  async getTrendingMarkets(filter: TrendingFilterQuery = {}): Promise<TrendingQueryResult> {
    const { records, cached } = await this.loadActiveMarkets();

    const minLiquidity =
      typeof filter.minLiquidity === "number" && Number.isFinite(filter.minLiquidity) && filter.minLiquidity >= 0
        ? filter.minLiquidity
        : 0;
    const minVolume24h =
      typeof filter.minVolume24h === "number" && Number.isFinite(filter.minVolume24h) && filter.minVolume24h >= 0
        ? filter.minVolume24h
        : 0;
    const limit =
      typeof filter.limit === "number" && Number.isFinite(filter.limit)
        ? Math.max(1, Math.min(100, Math.floor(filter.limit)))
        : 20;
    const sortBy: TrendingSortBy =
      filter.sortBy === "liquidity" || filter.sortBy === "spread" || filter.sortBy === "impliedEdge"
        ? filter.sortBy
        : "volume24h";

    const matched = records
      .map((r) => r.item)
      .filter((item) => item.liquidity >= minLiquidity && item.volume24h >= minVolume24h);

    matched.sort((a, b) => {
      if (sortBy === "liquidity") {
        if (b.liquidity !== a.liquidity) return b.liquidity - a.liquidity;
        return b.volume24h - a.volume24h;
      }
      if (sortBy === "spread") {
        const sa = a.spread ?? -1;
        const sb = b.spread ?? -1;
        if (sb !== sa) return sb - sa;
        return b.volume24h - a.volume24h;
      }
      if (sortBy === "impliedEdge") {
        const ea = Math.abs(a.arbitrageSignal.impliedDeviation);
        const eb = Math.abs(b.arbitrageSignal.impliedDeviation);
        if (eb !== ea) return eb - ea;
        return b.volume24h - a.volume24h;
      }
      if (b.volume24h !== a.volume24h) return b.volume24h - a.volume24h;
      return b.liquidity - a.liquidity;
    });

    return {
      generatedAt: new Date().toISOString(),
      source: "polymarket-gamma",
      cached,
      totalMarketsScanned: records.length,
      totalMatched: matched.length,
      items: matched.slice(0, limit)
    };
  }

  async searchMarkets(query: SearchMarketsQuery = {}): Promise<SearchMarketsResult> {
    const { records, cached } = await this.loadActiveMarkets();
    const q = (query.q ?? "").trim();
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    const minLiquidity =
      typeof query.minLiquidity === "number" && Number.isFinite(query.minLiquidity) && query.minLiquidity >= 0
        ? query.minLiquidity
        : 0;
    const limit =
      typeof query.limit === "number" && Number.isFinite(query.limit)
        ? Math.max(1, Math.min(100, Math.floor(query.limit)))
        : 20;

    const scored: Array<{ item: PolymarketMarketItem; score: number }> = [];
    for (const rec of records) {
      if (rec.item.liquidity < minLiquidity) continue;
      if (tokens.length === 0) {
        scored.push({ item: rec.item, score: 1 });
        continue;
      }
      const allMatch = tokens.every((tok) => rec.searchText.includes(tok));
      if (!allMatch) continue;
      const qLower = rec.item.question.toLowerCase();
      const exactQuestionHit = qLower.includes(q.toLowerCase()) ? 3 : 0;
      const titleTokenHits = tokens.filter((tok) => qLower.includes(tok)).length;
      scored.push({ item: rec.item, score: exactQuestionHit + titleTokenHits + 1 });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.item.volume24h !== a.item.volume24h) return b.item.volume24h - a.item.volume24h;
      return b.item.liquidityScore - a.item.liquidityScore;
    });

    return {
      generatedAt: new Date().toISOString(),
      source: "polymarket-gamma",
      cached,
      query: q,
      totalMarketsScanned: records.length,
      totalMatched: scored.length,
      items: scored.slice(0, limit).map((entry) => entry.item)
    };
  }
}
