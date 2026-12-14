import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET as actionGet, OPTIONS as actionOptions } from "@/app/api/actions/rebalance/route";
import { CoinGeckoClient } from "@/lib/coingecko";
import { EvidenceLedger } from "@/lib/evidence";
import { evaluateTreasuryPolicies } from "@/lib/policy-engine";
import { TokenHolding } from "@/lib/types";

function makeHolding(overrides: Partial<TokenHolding>): TokenHolding {
  return {
    mint: "So11111111111111111111111111111111111111112",
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    amount: 100,
    rawAmount: "100000000000",
    isNativeSol: true,
    isStablecoin: false,
    tokenProgram: "Native",
    priceUsd: 200,
    priceSource: "simple_token_price",
    valueUsd: 20000,
    shareOfTreasuryPct: 50,
    priceChange24hPct: 1.5,
    topPoolLiquidityUsd: 5000000,
    topPoolName: "SOL/USDC",
    topPoolAddress: "pool1",
    gtScore: 95,
    top10HolderPct: 12,
    marketCapUsd: 90000000000,
    fdvUsd: 110000000000,
    mcapToFdvRatio: 0.818,
    safeChunkTradeUsd: 500000,
    evidenceIds: ["E1"],
    ...overrides,
  };
}

describe("Evidence Provenance Ledger", () => {
  it("assigns sequential Evidence IDs, preserves source/endpoint/value, and retrieves entries", () => {
    const ledger = new EvidenceLedger();
    const id1 = ledger.record({
      source: "CoinGecko API",
      endpoint: "/simple/token_price/solana",
      label: "SOL Spot Price",
      value: 215.42,
      fetchedAt: "2026-12-04T12:00:00.000Z",
    });
    const id2 = ledger.record({
      source: "Solana Mainnet RPC",
      endpoint: "https://api.mainnet-beta.solana.com (getBalance)",
      label: "Native SOL Balance",
      value: 125.5,
    });
    const id3 = ledger.record({
      source: "Jupiter API",
      endpoint: "https://lite-api.jup.ag/swap/v1/quote",
      label: "Quote Out",
      value: { outAmount: "215000000" },
    });

    expect(id1).toBe("E1");
    expect(id2).toBe("E2");
    expect(id3).toBe("E3");
    expect(ledger.size()).toBe(3);
    expect(ledger.getById("E1")?.value).toBe(215.42);
    expect(ledger.getById("E2")?.source).toBe("Solana Mainnet RPC");

    const summary = ledger.toCitationsSummary();
    expect(summary).toContain("[E1] CoinGecko API");
    expect(summary).toContain("[E2] Solana Mainnet RPC");
    expect(summary).toContain("[E3] Jupiter API");
  });
});

describe("Autonomous Policy Engine Math", () => {
  it("evaluates PASS across all 4 policies for a well-diversified, liquid, high-runway treasury", () => {
    const ledger = new EvidenceLedger();
    const usdc = makeHolding({
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      amount: 400000,
      rawAmount: "400000000000",
      isNativeSol: false,
      isStablecoin: true,
      priceUsd: 1,
      valueUsd: 400000,
      shareOfTreasuryPct: 50,
      topPoolLiquidityUsd: null,
      mcapToFdvRatio: null,
      evidenceIds: ["E1"],
    });
    const sol = makeHolding({
      symbol: "SOL",
      valueUsd: 200000,
      shareOfTreasuryPct: 25,
      topPoolLiquidityUsd: 25000000,
      safeChunkTradeUsd: 2500000,
      mcapToFdvRatio: 0.85,
      evidenceIds: ["E2"],
    });
    const jup = makeHolding({
      mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      symbol: "JUP",
      isNativeSol: false,
      valueUsd: 200000,
      shareOfTreasuryPct: 25,
      topPoolLiquidityUsd: 10000000,
      safeChunkTradeUsd: 1000000,
      mcapToFdvRatio: 0.55,
      evidenceIds: ["E3"],
    });

    const result = evaluateTreasuryPolicies({
      holdings: [usdc, sol, jup],
      totalValueUsd: 800000,
      totalStablecoinUsd: 400000,
      thresholds: { monthlyBurnUsd: 50000 },
      ledger,
    });

    expect(result.runwayMonths).toBe(8);
    expect(result.overallHealth).toBe("PASS");
    expect(result.policies.every((p) => p.status === "PASS")).toBe(true);
  });

  it("flags CRITICAL runway, concentration, illiquid pool exit, and high-FDV dilution risks", () => {
    const ledger = new EvidenceLedger();
    const usdc = makeHolding({
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      symbol: "USDC",
      isNativeSol: false,
      isStablecoin: true,
      amount: 50000,
      priceUsd: 1,
      valueUsd: 50000,
      shareOfTreasuryPct: 10,
    });
    const lowFloatToken = makeHolding({
      mint: "LowFloatMint1111111111111111111111111111111",
      symbol: "LOWF",
      isNativeSol: false,
      isStablecoin: false,
      amount: 450000,
      priceUsd: 1,
      valueUsd: 450000,
      shareOfTreasuryPct: 90,
      topPoolLiquidityUsd: 1000000, // 45% of pool (> 25% CRITICAL)
      safeChunkTradeUsd: 100000,
      mcapToFdvRatio: 0.12, // < 0.20 CRITICAL
    });

    const result = evaluateTreasuryPolicies({
      holdings: [lowFloatToken, usdc],
      totalValueUsd: 500000,
      totalStablecoinUsd: 50000,
      thresholds: { monthlyBurnUsd: 50000 },
      ledger,
    });

    expect(result.runwayMonths).toBe(1);
    expect(result.overallHealth).toBe("CRITICAL");

    const byId = Object.fromEntries(result.policies.map((p) => [p.id, p]));
    expect(byId.stablecoin_runway.status).toBe("CRITICAL");
    expect(byId.single_asset_concentration.status).toBe("CRITICAL");
    expect(byId.liquidity_exit_risk.status).toBe("CRITICAL");
    expect(byId.high_fdv_dilution_risk.status).toBe("CRITICAL");
  });

  it("exposure-weights liquidity severity: illiquid dust in a stable treasury is WARN, not CRITICAL", () => {
    const ledger = new EvidenceLedger();
    const usdc = makeHolding({
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      symbol: "USDC",
      isNativeSol: false,
      isStablecoin: true,
      valueUsd: 1_480_000_000,
      shareOfTreasuryPct: 99.99,
      topPoolLiquidityUsd: null,
      safeChunkTradeUsd: null,
      mcapToFdvRatio: null,
    });
    const dust = makeHolding({
      mint: "BHztu7DustMint11111111111111111111111111111",
      symbol: "DUST",
      isNativeSol: false,
      valueUsd: 91_000,
      shareOfTreasuryPct: 0.006,
      topPoolLiquidityUsd: 1.24,
      safeChunkTradeUsd: 0.12,
      mcapToFdvRatio: null,
    });
    const result = evaluateTreasuryPolicies({
      holdings: [usdc, dust],
      totalValueUsd: 1_480_091_000,
      totalStablecoinUsd: 1_480_000_000,
      thresholds: { monthlyBurnUsd: 50000 },
      ledger,
    });
    const byId = Object.fromEntries(result.policies.map((p) => [p.id, p]));
    expect(byId.liquidity_exit_risk.status).toBe("WARN");
    expect(byId.liquidity_exit_risk.recommendedAction).toContain("<$1");
    expect(result.overallHealth).not.toBe("CRITICAL");
  });
});

describe("CoinGecko Client Formatting, Caching, Deduplication, and 429 Backoff", () => {
  it("uses Pro base URL & header when API key is provided, caches responses, and deduplicates concurrent requests", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain("https://pro-api.coingecko.com/api/v3");
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-cg-pro-api-key"]).toBe("cg_test_pro_key");

      return new Response(
        JSON.stringify({
          So11111111111111111111111111111111111111112: {
            usd: 220.12345678,
            usd_market_cap: 100000000000,
            usd_24h_vol: 3000000000,
            usd_24h_change: 4.2,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const client = new CoinGeckoClient({
      fetchFn: fetchMock as unknown as typeof fetch,
      apiKey: "cg_test_pro_key",
    });

    const ledger1 = new EvidenceLedger();
    const ledger2 = new EvidenceLedger();

    // Concurrent calls should deduplicate to a single fetch
    const [r1, r2] = await Promise.all([
      client.getSolanaTokenPrices(
        ["So11111111111111111111111111111111111111112"],
        ledger1
      ),
      client.getSolanaTokenPrices(
        ["So11111111111111111111111111111111111111112"],
        ledger2
      ),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r1["So11111111111111111111111111111111111111112"].usd).toBe(220.12345678);
    expect(r2["So11111111111111111111111111111111111111112"].usd).toBe(220.12345678);

    // Subsequent call within TTL should hit cache
    const ledger3 = new EvidenceLedger();
    await client.getSolanaTokenPrices(
      ["So11111111111111111111111111111111111111112"],
      ledger3
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ledger3.size()).toBe(1);
  });

  it("retries HTTP 429 with exponential backoff and parses /coins/megafilter + /rwas/markets", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calls++;
      const url = String(input);
      if (calls === 1) {
        return new Response("Rate limit", {
          status: 429,
          headers: { "retry-after": "0.01" },
        });
      }
      if (url.includes("/coins/megafilter")) {
        return new Response(
          JSON.stringify([
            {
              id: "jupiter-exchange-solana",
              symbol: "jup",
              name: "Jupiter",
              current_price: 1.15,
              market_cap: 1500000000,
              fully_diluted_valuation: 10000000000,
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes("/rwas/markets")) {
        return new Response(
          JSON.stringify([
            {
              id: "gold",
              symbol: "xau",
              name: "Gold",
              asset_type: "commodity",
              tokenized_market_data: {
                current_price: 3749.38,
                market_cap: 5396003680,
                total_volume: 695949674,
                price_change_percentage_24h: 3.31623,
              },
            },
          ]),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const client = new CoinGeckoClient({
      fetchFn: fetchMock as unknown as typeof fetch,
      apiKey: "cg_test_pro_key",
    });
    const ledger = new EvidenceLedger();

    const megafilter = await client.getSolanaMegafilterMetrics(ledger);
    expect(calls).toBe(2); // 1st 429 + 1 retry
    expect(megafilter["jupiter-exchange-solana"].mcapToFdvRatio).toBe(0.15);

    const rwas = await client.getRwaBenchmarks(ledger);
    expect(rwas).toHaveLength(1);
    expect(rwas[0].symbol).toBe("XAU");
    expect(rwas[0].priceUsd).toBe(3749.38);
    expect(rwas[0].priceChange24hPct).toBe(3.32);
    expect(rwas[0].marketCapUsd).toBe(5396003680);
    expect(ledger.size()).toBeGreaterThanOrEqual(2);
  });
});

describe("Solana Actions / Blinks Schema & Headers", () => {
  it("validates public/actions.json schema", () => {
    const actionsPath = path.join(process.cwd(), "public", "actions.json");
    const raw = JSON.parse(fs.readFileSync(actionsPath, "utf8")) as {
      rules?: Array<{ pathPattern: string; apiPath: string }>;
    };
    expect(Array.isArray(raw.rules)).toBe(true);
    expect(raw.rules?.[0]).toEqual({
      pathPattern: "/api/actions/**",
      apiPath: "/api/actions/**",
    });
  });

  it("returns Solana Actions v2.1.3 metadata and Mainnet CAIP-2 headers on GET and OPTIONS", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/actions/rebalance?treasury=7VHUFJHWu2CuExkJcJrzhQPJ2oygupTWkL2A2For4BmE&amount=2"
    );
    const getRes = await actionGet(req);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("X-Action-Version")).toBe("2.1.3");
    expect(getRes.headers.get("X-Blockchain-Ids")).toBe(
      "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
    );
    expect(getRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const body = (await getRes.json()) as {
      type: string;
      title: string;
      description: string;
      links: { actions: Array<{ type: string; href: string }> };
    };
    expect(body.type).toBe("action");
    expect(body.title).toContain("TreasuryGuard");
    expect(body.description).toContain("Market & Onchain Data Powered by CoinGecko API");
    expect(body.links.actions.length).toBeGreaterThanOrEqual(2);

    const optRes = await actionOptions();
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("X-Action-Version")).toBe("2.1.3");
    expect(optRes.headers.get("X-Blockchain-Ids")).toBe(
      "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
    );
  });
});
