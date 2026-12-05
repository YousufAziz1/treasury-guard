import { EvidenceLedger } from "./evidence";
import { RwaBenchmark } from "./types";

const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const CG_PUBLIC_BASE = "https://api.coingecko.com/api/v3";
const GECKOTERMINAL_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";

interface CacheItem<T> {
  expiresAt: number;
  data: T;
  fetchedAt: string;
}

export interface SimpleTokenPriceData {
  usd: number | null;
  usdMarketCap: number | null;
  usd24hVol: number | null;
  usd24hChange: number | null;
  sourceEndpoint: string;
  priceSource: "simple_token_price" | "onchain_token_price" | "unavailable";
}

export interface PoolDepthResult {
  topPoolLiquidityUsd: number | null;
  topPoolName: string | null;
  topPoolAddress: string | null;
  topPoolDex: string | null;
  poolCount: number;
  endpoint: string;
}

export interface TokenSecurityInfoResult {
  symbol: string | null;
  name: string | null;
  coingeckoCoinId: string | null;
  gtScore: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  top10HolderPct: number | null;
  infoEndpoint: string;
  holdersEndpoint: string | null;
}

export interface MegafilterTokenEntry {
  id: string;
  symbol: string;
  name: string;
  currentPrice: number | null;
  marketCap: number | null;
  fullyDilutedValuation: number | null;
  mcapToFdvRatio: number | null;
  endpoint: string;
}

export class CoinGeckoClient {
  private cache = new Map<string, CacheItem<unknown>>();
  private inFlight = new Map<string, Promise<{ data: unknown; fetchedAt: string }>>();
  private readonly fetchFn: typeof fetch;
  private readonly apiKeyOverride?: string;

  constructor(options?: { fetchFn?: typeof fetch; apiKey?: string }) {
    this.fetchFn = options?.fetchFn ?? fetch;
    this.apiKeyOverride = options?.apiKey;
  }

  get apiKey(): string {
    const raw = this.apiKeyOverride ?? process.env.COINGECKO_PRO_API_KEY ?? "";
    return raw.trim();
  }

  get isPro(): boolean {
    return this.apiKey.length > 0;
  }

  get baseUrl(): string {
    return this.isPro ? CG_PRO_BASE : CG_PUBLIC_BASE;
  }

  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Executes a GET request with:
   * - In-memory TTL caching
   * - Concurrent request deduplication
   * - Exponential backoff on HTTP 429 (honoring Retry-After when supplied)
   */
  async fetchJson<T>(
    url: string,
    options: { headers?: Record<string, string>; ttlMs?: number } = {}
  ): Promise<{ data: T; fetchedAt: string; cached: boolean }> {
    const ttlMs = options.ttlMs ?? 60_000;
    const now = Date.now();

    const cached = this.cache.get(url);
    if (cached && cached.expiresAt > now) {
      return { data: cached.data as T, fetchedAt: cached.fetchedAt, cached: true };
    }

    const existingFlight = this.inFlight.get(url);
    if (existingFlight) {
      const res = await existingFlight;
      return { data: res.data as T, fetchedAt: res.fetchedAt, cached: false };
    }

    const flight = (async () => {
      const maxRetries = 3;
      let lastError: Error | null = null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const response = await this.fetchFn(url, {
            method: "GET",
            headers: {
              Accept: "application/json",
              ...(options.headers ?? {}),
            },
          });

          if (response.status === 429 && attempt < maxRetries) {
            const retryAfterHeader = response.headers.get("retry-after");
            const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
            const rawBackoffMs = Number.isFinite(retryAfterSec)
              ? Math.max(250, retryAfterSec * 1000)
              : 750 * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
            const backoffMs = Math.min(4_000, rawBackoffMs);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }

          if (!response.ok) {
            const bodyText = await response.text().catch(() => "");
            const err = new Error(
              `HTTP ${response.status} from ${url}: ${bodyText.slice(0, 200)}`
            ) as Error & { status?: number };
            err.status = response.status;
            throw err;
          }

          const data = (await response.json()) as T;
          const fetchedAt = new Date().toISOString();
          this.cache.set(url, {
            data,
            fetchedAt,
            expiresAt: Date.now() + ttlMs,
          });
          return { data, fetchedAt };
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          const status = (err as { status?: number })?.status;
          if (status && status !== 429) {
            throw lastError;
          }
          if (attempt >= maxRetries) {
            throw lastError;
          }
        }
      }

      throw lastError ?? new Error(`Failed to fetch ${url}`);
    })();

    this.inFlight.set(url, flight);
    try {
      const res = await flight;
      return { data: res.data as T, fetchedAt: res.fetchedAt, cached: false };
    } finally {
      this.inFlight.delete(url);
    }
  }

  private getCgHeaders(): Record<string, string> {
    return this.isPro ? { "x-cg-pro-api-key": this.apiKey } : {};
  }

  /**
   * Endpoint 1:
   * - GET /simple/token_price/solana (precision=full)
   * - GET /onchain/simple/networks/solana/token_price/{mint} (fallback for long-tail SPL tokens)
   */
  async getSolanaTokenPrices(
    mints: string[],
    ledger: EvidenceLedger
  ): Promise<Record<string, SimpleTokenPriceData>> {
    const uniqueMints = Array.from(new Set(mints.filter(Boolean)));
    const result: Record<string, SimpleTokenPriceData> = {};
    if (uniqueMints.length === 0) return result;

    // Batch in chunks of 40 to stay within URL limits
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueMints.length; i += 40) {
      chunks.push(uniqueMints.slice(i, i + 40));
    }

    const missingForOnchain: string[] = [];

    for (const chunk of chunks) {
      const path = `/simple/token_price/solana?contract_addresses=${encodeURIComponent(
        chunk.join(",")
      )}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&precision=full`;
      const url = `${this.baseUrl}${path}`;

      try {
        const { data, fetchedAt } = await this.fetchJson<
          Record<
            string,
            {
              usd?: number;
              usd_market_cap?: number;
              usd_24h_vol?: number;
              usd_24h_change?: number;
            }
          >
        >(url, { headers: this.getCgHeaders(), ttlMs: 45_000 });

        for (const mint of chunk) {
          const entry = data[mint] ?? data[mint.toLowerCase()];
          if (entry && typeof entry.usd === "number" && Number.isFinite(entry.usd)) {
            result[mint] = {
              usd: entry.usd,
              usdMarketCap:
                typeof entry.usd_market_cap === "number" ? entry.usd_market_cap : null,
              usd24hVol:
                typeof entry.usd_24h_vol === "number" ? entry.usd_24h_vol : null,
              usd24hChange:
                typeof entry.usd_24h_change === "number" ? entry.usd_24h_change : null,
              sourceEndpoint: path,
              priceSource: "simple_token_price",
            };
            ledger.record({
              source: "CoinGecko API",
              endpoint: path,
              label: `Spot Price USD (${mint.slice(0, 6)}...)`,
              value: entry.usd,
              fetchedAt,
            });
          } else {
            missingForOnchain.push(mint);
          }
        }
      } catch (err) {
        ledger.record({
          source: "CoinGecko API",
          endpoint: path,
          label: "simple_token_price batch error",
          value: err instanceof Error ? err.message : String(err),
        });
        missingForOnchain.push(...chunk);
      }
    }

    // Long-tail fallback: GET /onchain/simple/networks/solana/token_price/{addresses}
    if (missingForOnchain.length > 0) {
      const onchainChunks: string[][] = [];
      for (let i = 0; i < missingForOnchain.length; i += 25) {
        onchainChunks.push(missingForOnchain.slice(i, i + 25));
      }

      for (const chunk of onchainChunks) {
        const joined = chunk.join(",");
        const cgOnchainPath = `/onchain/simple/networks/solana/token_price/${joined}`;
        const cgOnchainUrl = `${this.baseUrl}${cgOnchainPath}`;
        const gtFallbackUrl = `${GECKOTERMINAL_PUBLIC_BASE}/simple/networks/solana/token_price/${joined}`;

        let tokenPricesMap: Record<string, string> | undefined;
        let usedEndpoint = cgOnchainPath;
        let fetchedAt = new Date().toISOString();

        if (this.isPro) {
          try {
            const res = await this.fetchJson<{
              data?: { attributes?: { token_prices?: Record<string, string> } };
            }>(cgOnchainUrl, { headers: this.getCgHeaders(), ttlMs: 45_000 });
            tokenPricesMap = res.data?.data?.attributes?.token_prices;
            fetchedAt = res.fetchedAt;
          } catch {
            tokenPricesMap = undefined;
          }
        }

        if (!tokenPricesMap) {
          // Keyless fallback to GeckoTerminal public on-chain API
          try {
            const gtRes = await this.fetchJson<{
              data?: { attributes?: { token_prices?: Record<string, string> } };
            }>(gtFallbackUrl, { ttlMs: 45_000 });
            tokenPricesMap = gtRes.data?.data?.attributes?.token_prices;
            usedEndpoint = `/api/v2/simple/networks/solana/token_price/${joined} (GeckoTerminal keyless fallback)`;
            fetchedAt = gtRes.fetchedAt;
          } catch {
            tokenPricesMap = undefined;
          }
        }

        for (const mint of chunk) {
          const rawPrice =
            tokenPricesMap?.[mint] ?? tokenPricesMap?.[mint.toLowerCase()];
          const parsed = rawPrice !== undefined ? Number(rawPrice) : NaN;
          if (Number.isFinite(parsed) && parsed > 0) {
            result[mint] = {
              usd: parsed,
              usdMarketCap: null,
              usd24hVol: null,
              usd24hChange: null,
              sourceEndpoint: usedEndpoint,
              priceSource: "onchain_token_price",
            };
            ledger.record({
              source: "CoinGecko API",
              endpoint: usedEndpoint,
              label: `Onchain Long-Tail Price USD (${mint.slice(0, 6)}...)`,
              value: parsed,
              fetchedAt,
            });
          } else {
            result[mint] = {
              usd: null,
              usdMarketCap: null,
              usd24hVol: null,
              usd24hChange: null,
              sourceEndpoint: usedEndpoint,
              priceSource: "unavailable",
            };
          }
        }
      }
    }

    return result;
  }

  /**
   * Endpoint 2:
   * GET /onchain/networks/solana/tokens/{mint}/pools
   */
  async getTokenTopPools(
    mint: string,
    ledger: EvidenceLedger
  ): Promise<PoolDepthResult> {
    const path = `/onchain/networks/solana/tokens/${mint}/pools?page=1`;
    const primaryUrl = `${this.baseUrl}${path}`;
    const gtUrl = `${GECKOTERMINAL_PUBLIC_BASE}/networks/solana/tokens/${mint}/pools?page=1`;

    type PoolsResponse = {
      data?: Array<{
        id?: string;
        attributes?: {
          address?: string;
          name?: string;
          reserve_in_usd?: string;
          volume_usd?: { h24?: string };
        };
        relationships?: {
          dex?: { data?: { id?: string } };
        };
      }>;
    };

    let usedEndpoint = path;
    let payload: PoolsResponse | null = null;
    let fetchedAt = new Date().toISOString();

    if (this.isPro) {
      try {
        const res = await this.fetchJson<PoolsResponse>(primaryUrl, {
          headers: this.getCgHeaders(),
          ttlMs: 60_000,
        });
        payload = res.data;
        fetchedAt = res.fetchedAt;
      } catch {
        payload = null;
      }
    }

    if (!payload) {
      try {
        const gtRes = await this.fetchJson<PoolsResponse>(gtUrl, { ttlMs: 60_000 });
        payload = gtRes.data;
        fetchedAt = gtRes.fetchedAt;
        usedEndpoint = `/api/v2/networks/solana/tokens/${mint}/pools (GeckoTerminal keyless fallback)`;
      } catch (err) {
        ledger.record({
          source: "CoinGecko API",
          endpoint: path,
          label: `DEX Pool Liquidity Unavailable (${mint.slice(0, 6)}...)`,
          value: err instanceof Error ? err.message : "Unavailable",
        });
        return {
          topPoolLiquidityUsd: null,
          topPoolName: null,
          topPoolAddress: null,
          topPoolDex: null,
          poolCount: 0,
          endpoint: path,
        };
      }
    }

    const pools = payload?.data ?? [];
    let bestPool: (typeof pools)[number] | null = null;
    let bestLiquidity = -1;

    for (const pool of pools) {
      const liq = Number(pool.attributes?.reserve_in_usd ?? "NaN");
      if (Number.isFinite(liq) && liq > bestLiquidity) {
        bestLiquidity = liq;
        bestPool = pool;
      }
    }

    const topPoolLiquidityUsd = bestLiquidity >= 0 ? bestLiquidity : null;
    const topPoolName = bestPool?.attributes?.name ?? null;
    const topPoolAddress = bestPool?.attributes?.address ?? null;
    const topPoolDex = bestPool?.relationships?.dex?.data?.id ?? null;

    if (topPoolLiquidityUsd !== null) {
      ledger.record({
        source: "CoinGecko API",
        endpoint: usedEndpoint,
        label: `Top DEX Pool Reserve USD (${mint.slice(0, 6)}...)`,
        value: topPoolLiquidityUsd,
        fetchedAt,
        notes: topPoolName ?? undefined,
      });
    }

    return {
      topPoolLiquidityUsd,
      topPoolName,
      topPoolAddress,
      topPoolDex,
      poolCount: pools.length,
      endpoint: usedEndpoint,
    };
  }

  /**
   * Endpoint 3:
   * GET /onchain/networks/solana/tokens/{mint}/info
   * GET /onchain/networks/solana/tokens/{mint}/top_holders
   */
  async getTokenInfoAndTopHolders(
    mint: string,
    ledger: EvidenceLedger
  ): Promise<TokenSecurityInfoResult> {
    const infoPath = `/onchain/networks/solana/tokens/${mint}/info`;
    const holdersPath = `/onchain/networks/solana/tokens/${mint}/top_holders`;

    type TokenInfoPayload = {
      data?: {
        attributes?: {
          symbol?: string;
          name?: string;
          coingecko_coin_id?: string | null;
          gt_score?: number | null;
          market_cap_usd?: string | number | null;
          fdv_usd?: string | number | null;
        };
      };
    };

    type TopHoldersPayload = {
      data?: {
        attributes?: {
          holders?: Array<{ percentage?: string | number }>;
        };
      };
    };

    let usedInfoEndpoint = infoPath;
    let infoData: TokenInfoPayload | null = null;
    let infoFetchedAt = new Date().toISOString();

    if (this.isPro) {
      try {
        const res = await this.fetchJson<TokenInfoPayload>(
          `${this.baseUrl}${infoPath}`,
          { headers: this.getCgHeaders(), ttlMs: 300_000 }
        );
        infoData = res.data;
        infoFetchedAt = res.fetchedAt;
      } catch {
        infoData = null;
      }
    }

    if (!infoData) {
      try {
        const gtRes = await this.fetchJson<TokenInfoPayload>(
          `${GECKOTERMINAL_PUBLIC_BASE}/networks/solana/tokens/${mint}/info`,
          { ttlMs: 300_000 }
        );
        infoData = gtRes.data;
        infoFetchedAt = gtRes.fetchedAt;
        usedInfoEndpoint = `/api/v2/networks/solana/tokens/${mint}/info (GeckoTerminal keyless fallback)`;
      } catch {
        infoData = null;
      }
    }

    const attrs = infoData?.data?.attributes;
    const gtScore =
      typeof attrs?.gt_score === "number" && Number.isFinite(attrs.gt_score)
        ? attrs.gt_score
        : null;
    const marketCapUsd =
      attrs?.market_cap_usd !== undefined && attrs?.market_cap_usd !== null
        ? Number(attrs.market_cap_usd)
        : null;
    const fdvUsd =
      attrs?.fdv_usd !== undefined && attrs?.fdv_usd !== null
        ? Number(attrs.fdv_usd)
        : null;

    if (gtScore !== null) {
      ledger.record({
        source: "CoinGecko API",
        endpoint: usedInfoEndpoint,
        label: `GT Security Score (${attrs?.symbol ?? mint.slice(0, 6)})`,
        value: gtScore,
        fetchedAt: infoFetchedAt,
      });
    }

    // Fetch top_holders (available on CoinGecko Pro/Analyst; skipped in keyless mode)
    let top10HolderPct: number | null = null;
    let usedHoldersEndpoint: string | null = null;

    if (this.isPro) {
      try {
        const holdersRes = await this.fetchJson<TopHoldersPayload>(
          `${this.baseUrl}${holdersPath}`,
          { headers: this.getCgHeaders(), ttlMs: 300_000 }
        );
        const holders = holdersRes.data?.data?.attributes?.holders ?? [];
        if (holders.length > 0) {
          const top10 = holders.slice(0, 10);
          const sum = top10.reduce((acc, h) => {
            const pct = Number(h.percentage ?? 0);
            return acc + (Number.isFinite(pct) ? pct : 0);
          }, 0);
          top10HolderPct = Number(sum.toFixed(2));
          usedHoldersEndpoint = holdersPath;
          ledger.record({
            source: "CoinGecko API",
            endpoint: holdersPath,
            label: `Top-10 Holder Concentration % (${attrs?.symbol ?? mint.slice(0, 6)})`,
            value: top10HolderPct,
            fetchedAt: holdersRes.fetchedAt,
          });
        }
      } catch {
        usedHoldersEndpoint = null;
      }
    }

    return {
      symbol: attrs?.symbol ?? null,
      name: attrs?.name ?? null,
      coingeckoCoinId: attrs?.coingecko_coin_id ?? null,
      gtScore,
      marketCapUsd:
        marketCapUsd !== null && Number.isFinite(marketCapUsd) ? marketCapUsd : null,
      fdvUsd: fdvUsd !== null && Number.isFinite(fdvUsd) ? fdvUsd : null,
      top10HolderPct,
      infoEndpoint: usedInfoEndpoint,
      holdersEndpoint: usedHoldersEndpoint,
    };
  }

  /**
   * Endpoint 4:
   * GET /coins/megafilter (new Dec 1, 2026 endpoint — filter Solana tokens & compute MCap/FDV dilution risk)
   * Falls back to /coins/markets?category=solana-ecosystem in keyless mode if /coins/megafilter requires Pro plan.
   */
  async getSolanaMegafilterMetrics(
    ledger: EvidenceLedger
  ): Promise<Record<string, MegafilterTokenEntry>> {
    const megafilterPath =
      "/coins/megafilter?networks=solana&vs_currency=usd&order=market_cap_desc&per_page=100&page=1";
    const fallbackMarketsPath =
      "/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1";

    type MarketCoinRow = {
      id: string;
      symbol: string;
      name: string;
      current_price?: number | null;
      market_cap?: number | null;
      fully_diluted_valuation?: number | null;
    };

    let rows: MarketCoinRow[] = [];
    let usedEndpoint = megafilterPath;
    let fetchedAt = new Date().toISOString();
    let loadedPrimary = false;

    if (this.isPro) {
      try {
        const res = await this.fetchJson<MarketCoinRow[]>(
          `${this.baseUrl}${megafilterPath}`,
          { headers: this.getCgHeaders(), ttlMs: 300_000 }
        );
        rows = Array.isArray(res.data) ? res.data : [];
        fetchedAt = res.fetchedAt;
        loadedPrimary = true;
      } catch {
        loadedPrimary = false;
      }
    }

    if (!loadedPrimary) {
      try {
        const fbRes = await this.fetchJson<MarketCoinRow[]>(
          `${CG_PUBLIC_BASE}${fallbackMarketsPath}`,
          { ttlMs: 300_000 }
        );
        rows = Array.isArray(fbRes.data) ? fbRes.data : [];
        fetchedAt = fbRes.fetchedAt;
        usedEndpoint = `${fallbackMarketsPath} (keyless fallback for /coins/megafilter)`;
      } catch (err) {
        ledger.record({
          source: "CoinGecko API",
          endpoint: megafilterPath,
          label: "Megafilter Solana FDV Query Error",
          value: err instanceof Error ? err.message : String(err),
        });
        return {};
      }
    }

    const index: Record<string, MegafilterTokenEntry> = {};
    for (const row of rows) {
      const mc =
        typeof row.market_cap === "number" && row.market_cap > 0
          ? row.market_cap
          : null;
      const fdv =
        typeof row.fully_diluted_valuation === "number" &&
        row.fully_diluted_valuation > 0
          ? row.fully_diluted_valuation
          : null;
      const ratio = mc !== null && fdv !== null ? Number((mc / fdv).toFixed(4)) : null;

      const entry: MegafilterTokenEntry = {
        id: row.id,
        symbol: row.symbol.toUpperCase(),
        name: row.name,
        currentPrice:
          typeof row.current_price === "number" ? row.current_price : null,
        marketCap: mc,
        fullyDilutedValuation: fdv,
        mcapToFdvRatio: ratio,
        endpoint: usedEndpoint,
      };
      index[row.id.toLowerCase()] = entry;
      if (!index[`sym:${row.symbol.toUpperCase()}`]) {
        index[`sym:${row.symbol.toUpperCase()}`] = entry;
      }
    }

    ledger.record({
      source: "CoinGecko API",
      endpoint: usedEndpoint,
      label: "Solana Ecosystem Megafilter FDV Snapshot",
      value: `${rows.length} tokens indexed`,
      fetchedAt,
    });

    return index;
  }

  /**
   * Endpoint 5:
   * GET /rwas/markets (tokenized T-bills & RWAs benchmark for idle treasury diversification)
   * Falls back to /coins/markets?category=real-world-assets-rwa in keyless mode if Pro endpoint returns 401/403/404.
   */
  async getRwaBenchmarks(ledger: EvidenceLedger): Promise<RwaBenchmark[]> {
    const rwaPath = "/rwas/markets?vs_currency=usd&per_page=10&page=1";
    const tbillMarketsPath =
      "/coins/markets?vs_currency=usd&category=tokenized-treasury-bills&order=market_cap_desc&per_page=10&page=1";
    const fallbackRwaPath =
      "/coins/markets?vs_currency=usd&category=real-world-assets-rwa&order=market_cap_desc&per_page=10&page=1";

    type RwaMarketData = {
      current_price?: number | null;
      market_cap?: number | null;
      total_volume?: number | null;
      price_change_percentage_24h?: number | null;
    };

    type RwaApiRow = {
      id?: string;
      symbol?: string;
      name?: string;
      asset_type?: string;
      current_price?: number | null;
      price?: number | null;
      market_cap?: number | null;
      total_volume?: number | null;
      price_change_percentage_24h?: number | null;
      apy?: number | null;
      yield?: number | null;
      category?: string;
      tokenized_market_data?: RwaMarketData | null;
    };

    let rows: RwaApiRow[] = [];
    let usedEndpoint = rwaPath;
    let fetchedAt = new Date().toISOString();
    let loadedPrimary = false;

    if (this.isPro) {
      try {
        const res = await this.fetchJson<RwaApiRow[] | { data?: RwaApiRow[] }>(
          `${this.baseUrl}${rwaPath}`,
          { headers: this.getCgHeaders(), ttlMs: 300_000 }
        );
        rows = Array.isArray(res.data)
          ? res.data
          : Array.isArray(res.data?.data)
          ? res.data.data
          : [];
        fetchedAt = res.fetchedAt;
        loadedPrimary = rows.length > 0;
      } catch {
        loadedPrimary = false;
      }
    }

    if (!loadedPrimary) {
      for (const fbPath of [tbillMarketsPath, fallbackRwaPath]) {
        try {
          const fbRes = await this.fetchJson<RwaApiRow[]>(
            `${this.isPro ? this.baseUrl : CG_PUBLIC_BASE}${fbPath}`,
            { headers: this.getCgHeaders(), ttlMs: 300_000 }
          );
          const fbRows = Array.isArray(fbRes.data) ? fbRes.data : [];
          if (fbRows.length > 0) {
            rows = fbRows;
            fetchedAt = fbRes.fetchedAt;
            usedEndpoint = `${fbPath} (fallback for /rwas/markets)`;
            break;
          }
        } catch {
          // try next fallback category
        }
      }

      if (rows.length === 0) {
        ledger.record({
          source: "CoinGecko API",
          endpoint: rwaPath,
          label: "RWA Benchmarks Fetch Error",
          value: "No RWA market rows returned from CoinGecko API",
        });
        return [];
      }
    }

    // If any /rwas/markets row is missing tokenized_market_data.current_price,
    // enrich via /coins/markets?category=tokenized-treasury-bills or real-world-assets-rwa
    const hasMissingPrice = rows.slice(0, 8).some((row) => {
      const p =
        row.tokenized_market_data?.current_price ??
        row.current_price ??
        row.price ??
        null;
      return typeof p !== "number" || !Number.isFinite(p);
    });

    const fallbackIndex = new Map<string, RwaApiRow>();
    if (hasMissingPrice) {
      for (const catPath of [tbillMarketsPath, fallbackRwaPath]) {
        try {
          const catRes = await this.fetchJson<RwaApiRow[]>(
            `${this.isPro ? this.baseUrl : CG_PUBLIC_BASE}${catPath}`,
            { headers: this.getCgHeaders(), ttlMs: 300_000 }
          );
          for (const item of Array.isArray(catRes.data) ? catRes.data : []) {
            if (item.id) fallbackIndex.set(item.id.toLowerCase(), item);
            if (item.symbol) fallbackIndex.set(`sym:${item.symbol.toUpperCase()}`, item);
          }
        } catch {
          // ignore supplementary enrichment error
        }
      }
    }

    const benchmarks: RwaBenchmark[] = [];
    for (const row of rows.slice(0, 8)) {
      const tmd = row.tokenized_market_data ?? undefined;
      const fb =
        (row.id && fallbackIndex.get(row.id.toLowerCase())) ||
        (row.symbol && fallbackIndex.get(`sym:${row.symbol.toUpperCase()}`)) ||
        undefined;

      const rawPrice =
        tmd?.current_price ??
        row.current_price ??
        row.price ??
        fb?.current_price ??
        null;
      const price =
        typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : null;

      // Skip rows that remain unpriced even after fallback enrichment
      if (price === null) continue;

      const rawMcap = tmd?.market_cap ?? row.market_cap ?? fb?.market_cap ?? null;
      const mcap =
        typeof rawMcap === "number" && Number.isFinite(rawMcap) ? rawMcap : null;

      const rawVol =
        tmd?.total_volume ?? row.total_volume ?? fb?.total_volume ?? null;
      const vol =
        typeof rawVol === "number" && Number.isFinite(rawVol) ? rawVol : null;

      const rawChange24h =
        tmd?.price_change_percentage_24h ??
        row.price_change_percentage_24h ??
        fb?.price_change_percentage_24h ??
        null;
      const priceChange24hPct =
        typeof rawChange24h === "number" && Number.isFinite(rawChange24h)
          ? Number(rawChange24h.toFixed(2))
          : null;

      const apy =
        typeof row.apy === "number"
          ? row.apy
          : typeof row.yield === "number"
          ? row.yield
          : null;
      const symbol = (row.symbol ?? "RWA").toUpperCase();
      const name = row.name ?? symbol;
      const category =
        row.category ??
        (row.asset_type
          ? `Tokenized RWA · ${row.asset_type.toUpperCase()}`
          : "Tokenized T-Bills & RWAs");

      const evId = ledger.record({
        source: "CoinGecko API",
        endpoint: usedEndpoint,
        label: `RWA Benchmark (${symbol})`,
        value: {
          priceUsd: price,
          priceChange24hPct,
          marketCapUsd: mcap,
          apyPct: apy,
        },
        fetchedAt,
      });

      benchmarks.push({
        id: row.id ?? symbol.toLowerCase(),
        symbol,
        name,
        priceUsd: price,
        priceChange24hPct,
        marketCapUsd: mcap,
        volume24hUsd: vol,
        apyOrYieldPct: apy,
        category,
        evidenceId: evId,
      });
    }

    return benchmarks;
  }
}

export const defaultCoinGeckoClient = new CoinGeckoClient();
