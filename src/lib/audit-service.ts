import { CoinGeckoClient, defaultCoinGeckoClient } from "./coingecko";
import {
  COINGECKO_ATTRIBUTION,
  DEFAULT_AUDIT_THRESHOLDS,
  KNOWN_TOKEN_METADATA,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { evaluateTreasuryPolicies } from "./policy-engine";
import {
  fetchWalletHoldings,
  inspectSquadsOrWallet,
  isValidSolanaAddress,
} from "./solana-rpc";
import {
  AuditThresholds,
  TokenHolding,
  TreasuryAuditReport,
} from "./types";

/**
 * Performs a complete zero-hallucination TreasuryGuard audit for any Solana wallet or Squads v4 multisig.
 * Uses pure-JS Solana RPC + CoinGecko API (zero @solana/web3.js or @sqds/multisig imports).
 */
export async function runTreasuryAudit(
  address: string,
  options?: {
    thresholds?: Partial<AuditThresholds>;
    cgClient?: CoinGeckoClient;
  }
): Promise<TreasuryAuditReport> {
  const cleanAddress = address.trim();
  if (!isValidSolanaAddress(cleanAddress)) {
    throw new Error(`Invalid Solana public key: "${address}"`);
  }

  const cgClient = options?.cgClient ?? defaultCoinGeckoClient;
  const ledger = new EvidenceLedger();
  const thresholds: AuditThresholds = {
    monthlyBurnUsd:
      options?.thresholds?.monthlyBurnUsd ??
      DEFAULT_AUDIT_THRESHOLDS.monthlyBurnUsd,
    minRunwayMonths:
      options?.thresholds?.minRunwayMonths ??
      DEFAULT_AUDIT_THRESHOLDS.minRunwayMonths,
    maxConcentrationPct:
      options?.thresholds?.maxConcentrationPct ??
      DEFAULT_AUDIT_THRESHOLDS.maxConcentrationPct,
    maxPoolImpactPct:
      options?.thresholds?.maxPoolImpactPct ??
      DEFAULT_AUDIT_THRESHOLDS.maxPoolImpactPct,
    minMcapFdvRatio:
      options?.thresholds?.minMcapFdvRatio ??
      DEFAULT_AUDIT_THRESHOLDS.minMcapFdvRatio,
  };

  // 1. Inspect Squads v4 Multisig or Vault & fetch live RPC balances
  const { resolvedVaultAddress, squads } = await inspectSquadsOrWallet(
    cleanAddress,
    ledger
  );
  const rawHoldings = await fetchWalletHoldings(resolvedVaultAddress, ledger);

  // 2. Prioritize known/major tokens first (cap at top 40 mints for fast batch pricing)
  const prioritizedHoldings = [...rawHoldings].sort((a, b) => {
    const aKnown =
      a.isNativeSol || a.isStablecoin || Boolean(KNOWN_TOKEN_METADATA[a.mint])
        ? 1
        : 0;
    const bKnown =
      b.isNativeSol || b.isStablecoin || Boolean(KNOWN_TOKEN_METADATA[b.mint])
        ? 1
        : 0;
    if (aKnown !== bKnown) return bKnown - aKnown;
    return b.amount - a.amount;
  });
  const mints = prioritizedHoldings.slice(0, 40).map((h) => h.mint);

  const [pricesSettled, megafilterSettled, rwaSettled] =
    await Promise.allSettled([
      cgClient.getSolanaTokenPrices(mints, ledger),
      cgClient.getSolanaMegafilterMetrics(ledger),
      cgClient.getRwaBenchmarks(ledger),
    ]);

  const pricesMap =
    pricesSettled.status === "fulfilled" ? pricesSettled.value : {};
  const megafilterMap =
    megafilterSettled.status === "fulfilled" ? megafilterSettled.value : {};
  const rwaBenchmarks =
    rwaSettled.status === "fulfilled" ? rwaSettled.value : [];

  // Build preliminary priced holdings
  const holdings: TokenHolding[] = rawHoldings.map((raw) => {
    const priceData = pricesMap[raw.mint];
    const priceUsd = priceData?.usd ?? null;
    const valueUsd =
      priceUsd !== null ? Number((raw.amount * priceUsd).toFixed(4)) : null;

    const knownMeta = KNOWN_TOKEN_METADATA[raw.mint];
    const megafilterEntry =
      (knownMeta?.coingeckoId &&
        megafilterMap[knownMeta.coingeckoId.toLowerCase()]) ||
      megafilterMap[`sym:${raw.symbol.toUpperCase()}`] ||
      null;

    const marketCapUsd =
      priceData?.usdMarketCap ?? megafilterEntry?.marketCap ?? null;
    const fdvUsd = megafilterEntry?.fullyDilutedValuation ?? null;
    const mcapToFdvRatio =
      megafilterEntry?.mcapToFdvRatio ??
      (marketCapUsd !== null && fdvUsd !== null && fdvUsd > 0
        ? Number((marketCapUsd / fdvUsd).toFixed(4))
        : null);

    return {
      mint: raw.mint,
      symbol: raw.symbol,
      name: raw.name,
      decimals: raw.decimals,
      amount: raw.amount,
      rawAmount: raw.rawAmount,
      isNativeSol: raw.isNativeSol,
      isStablecoin: raw.isStablecoin,
      tokenProgram: raw.tokenProgram,
      priceUsd,
      priceSource: priceData?.priceSource ?? "unavailable",
      valueUsd,
      shareOfTreasuryPct: null,
      priceChange24hPct: priceData?.usd24hChange ?? null,
      topPoolLiquidityUsd: null,
      topPoolName: null,
      topPoolAddress: null,
      gtScore: null,
      top10HolderPct: null,
      marketCapUsd,
      fdvUsd,
      mcapToFdvRatio,
      safeChunkTradeUsd: null,
      evidenceIds: [raw.evidenceId],
    };
  });

  // Sort by USD value descending (unpriced last)
  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));

  const totalValueUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  const totalStablecoinUsd = holdings
    .filter((h) => h.isStablecoin)
    .reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);

  for (const h of holdings) {
    if (h.valueUsd !== null && totalValueUsd > 0) {
      h.shareOfTreasuryPct = Number(((h.valueUsd / totalValueUsd) * 100).toFixed(2));
    }
  }

  // 3. Enrich ONLY top 5 non-stable tokens by USD value in parallel
  const toEnrich = holdings
    .filter((h) => !h.isStablecoin && ((h.valueUsd ?? 0) > 1 || h.isNativeSol))
    .slice(0, 5);

  await Promise.allSettled(
    toEnrich.map(async (holding) => {
      const [poolSettled, infoSettled] = await Promise.allSettled([
        cgClient.getTokenTopPools(holding.mint, ledger),
        cgClient.getTokenInfoAndTopHolders(holding.mint, ledger),
      ]);

      if (poolSettled.status === "fulfilled") {
        const poolRes = poolSettled.value;
        holding.topPoolLiquidityUsd = poolRes.topPoolLiquidityUsd;
        holding.topPoolName = poolRes.topPoolName;
        holding.topPoolAddress = poolRes.topPoolAddress;

        if (poolRes.topPoolLiquidityUsd !== null) {
          holding.safeChunkTradeUsd = Number(
            (poolRes.topPoolLiquidityUsd * (thresholds.maxPoolImpactPct / 100)).toFixed(2)
          );
        }
      }

      if (infoSettled.status === "fulfilled") {
        const infoRes = infoSettled.value;
        if (infoRes.symbol && holding.symbol === holding.mint.slice(0, 6)) {
          holding.symbol = infoRes.symbol.toUpperCase();
        }
        if (infoRes.name && holding.name.startsWith("SPL Token (")) {
          holding.name = infoRes.name;
        }

        holding.gtScore = infoRes.gtScore;
        holding.top10HolderPct = infoRes.top10HolderPct;

        if (holding.marketCapUsd === null && infoRes.marketCapUsd !== null) {
          holding.marketCapUsd = infoRes.marketCapUsd;
        }
        if (holding.fdvUsd === null && infoRes.fdvUsd !== null) {
          holding.fdvUsd = infoRes.fdvUsd;
        }
        if (
          holding.mcapToFdvRatio === null &&
          holding.marketCapUsd !== null &&
          holding.fdvUsd !== null &&
          holding.fdvUsd > 0
        ) {
          holding.mcapToFdvRatio = Number(
            (holding.marketCapUsd / holding.fdvUsd).toFixed(4)
          );
        }

        if (infoRes.coingeckoCoinId && holding.mcapToFdvRatio === null) {
          const mf = megafilterMap[infoRes.coingeckoCoinId.toLowerCase()];
          if (mf?.mcapToFdvRatio !== null && mf?.mcapToFdvRatio !== undefined) {
            holding.mcapToFdvRatio = mf.mcapToFdvRatio;
            holding.marketCapUsd = holding.marketCapUsd ?? mf.marketCap;
            holding.fdvUsd = holding.fdvUsd ?? mf.fullyDilutedValuation;
          }
        }
      }
    })
  );

  // Attach any CoinGecko evidence IDs referencing each holding's mint prefix
  const allEntries = ledger.getAll();
  for (const h of holdings) {
    const prefix = h.mint.slice(0, 6);
    for (const ev of allEntries) {
      if (
        ev.source === "CoinGecko API" &&
        (ev.label.includes(prefix) || ev.endpoint.includes(`/${h.mint}`)) &&
        !h.evidenceIds.includes(ev.id)
      ) {
        h.evidenceIds.push(ev.id);
      }
    }
  }

  // 4. Evaluate the 4 autonomous policies
  const { runwayMonths, policies, overallHealth } = evaluateTreasuryPolicies({
    holdings,
    totalValueUsd: Number(totalValueUsd.toFixed(2)),
    totalStablecoinUsd: Number(totalStablecoinUsd.toFixed(2)),
    thresholds,
    ledger,
  });

  return {
    address: cleanAddress,
    resolvedVaultAddress,
    auditedAt: new Date().toISOString(),
    coingeckoTier: cgClient.isPro ? "pro" : "keyless_demo",
    attribution: COINGECKO_ATTRIBUTION,
    squads,
    thresholds,
    totalValueUsd: Number(totalValueUsd.toFixed(2)),
    totalStablecoinUsd: Number(totalStablecoinUsd.toFixed(2)),
    runwayMonths,
    overallHealth,
    holdings,
    policies,
    rwaBenchmarks,
    evidenceLedger: ledger.getAll(),
  };
}
