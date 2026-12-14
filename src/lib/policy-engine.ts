import { DEFAULT_AUDIT_THRESHOLDS } from "./constants";
import { EvidenceLedger } from "./evidence";
import {
  AuditThresholds,
  PolicyEvaluation,
  PolicyStatus,
  TokenHolding,
} from "./types";

const STATUS_SEVERITY: Record<PolicyStatus, number> = {
  PASS: 0,
  UNKNOWN: 1,
  WARN: 2,
  CRITICAL: 3,
};

export function worstPolicyStatus(statuses: PolicyStatus[]): PolicyStatus {
  let worst: PolicyStatus = "PASS";
  for (const s of statuses) {
    if (STATUS_SEVERITY[s] > STATUS_SEVERITY[worst]) {
      worst = s;
    }
  }
  return worst;
}

function mergeThresholds(
  overrides?: Partial<AuditThresholds>
): AuditThresholds {
  return {
    monthlyBurnUsd:
      overrides?.monthlyBurnUsd ?? DEFAULT_AUDIT_THRESHOLDS.monthlyBurnUsd,
    minRunwayMonths:
      overrides?.minRunwayMonths ?? DEFAULT_AUDIT_THRESHOLDS.minRunwayMonths,
    maxConcentrationPct:
      overrides?.maxConcentrationPct ??
      DEFAULT_AUDIT_THRESHOLDS.maxConcentrationPct,
    maxPoolImpactPct:
      overrides?.maxPoolImpactPct ?? DEFAULT_AUDIT_THRESHOLDS.maxPoolImpactPct,
    minMcapFdvRatio:
      overrides?.minMcapFdvRatio ?? DEFAULT_AUDIT_THRESHOLDS.minMcapFdvRatio,
  };
}

/**
 * Evaluates the 4 autonomous TreasuryGuard policies purely from verified on-chain + CoinGecko metrics.
 */
export function evaluateTreasuryPolicies(params: {
  holdings: TokenHolding[];
  totalValueUsd: number;
  totalStablecoinUsd: number;
  thresholds?: Partial<AuditThresholds>;
  ledger: EvidenceLedger;
}): {
  runwayMonths: number | null;
  policies: PolicyEvaluation[];
  overallHealth: PolicyStatus;
} {
  const thresholds = mergeThresholds(params.thresholds);

  const { holdings, totalValueUsd, totalStablecoinUsd, ledger } = params;

  // Policy 1: Stablecoin Runway Policy
  const runwayMonths =
    thresholds.monthlyBurnUsd > 0
      ? Number((totalStablecoinUsd / thresholds.monthlyBurnUsd).toFixed(2))
      : null;

  const stableEvidenceIds = holdings
    .filter((h) => h.isStablecoin)
    .map((h) => h.evidenceIds[0])
    .filter(Boolean);

  const runwayEvId = ledger.record({
    source: "Policy Engine",
    endpoint: "policy_engine/stablecoin_runway",
    label: "Computed Stablecoin Runway (Months)",
    value: runwayMonths ?? "N/A",
    notes: `Total Stablecoins $${totalStablecoinUsd.toFixed(2)} / Monthly Burn $${thresholds.monthlyBurnUsd}`,
  });

  let runwayStatus: PolicyStatus = "PASS";
  let runwaySummary = "";
  let runwayAction: string | undefined;

  if (runwayMonths === null) {
    runwayStatus = "UNKNOWN";
    runwaySummary = "Monthly burn must be > $0 to compute stablecoin runway.";
  } else if (runwayMonths < thresholds.minRunwayMonths * 0.5) {
    runwayStatus = "CRITICAL";
    runwaySummary = `Stablecoin runway is ${runwayMonths} months, severely below the ${thresholds.minRunwayMonths}-month minimum.`;
    runwayAction =
      totalValueUsd - totalStablecoinUsd >=
      thresholds.minRunwayMonths * thresholds.monthlyBurnUsd - totalStablecoinUsd
        ? `Rebalance non-stable assets into USDC or tokenized T-bills to restore at least ${thresholds.minRunwayMonths} months of operational runway.`
        : `Non-stable holdings ($${Math.max(0, totalValueUsd - totalStablecoinUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })}) cannot cover the $${(thresholds.minRunwayMonths * thresholds.monthlyBurnUsd - totalStablecoinUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })} shortfall to ${thresholds.minRunwayMonths} months — additional stablecoin funding is required.`;
  } else if (runwayMonths < thresholds.minRunwayMonths) {
    runwayStatus = "WARN";
    runwaySummary = `Stablecoin runway is ${runwayMonths} months, below the ${thresholds.minRunwayMonths}-month target.`;
    runwayAction = `Consider trimming overweight volatile positions into USDC/RWA yield reserves.`;
  } else {
    runwayStatus = "PASS";
    runwaySummary = `Stablecoin reserves cover ${runwayMonths} months of burn (target >= ${thresholds.minRunwayMonths} months).`;
  }

  const runwayPolicy: PolicyEvaluation = {
    id: "stablecoin_runway",
    name: "Stablecoin Runway Policy",
    status: runwayStatus,
    summary: runwaySummary,
    thresholdLabel: `>= ${thresholds.minRunwayMonths} months`,
    actualLabel: runwayMonths !== null ? `${runwayMonths} months` : "N/A",
    evidenceIds: Array.from(new Set([...stableEvidenceIds, runwayEvId])),
    details: {
      totalStablecoinUsd,
      monthlyBurnUsd: thresholds.monthlyBurnUsd,
      runwayMonths,
    },
    recommendedAction: runwayAction,
  };

  // Policy 2: Single-Asset Concentration Policy (non-stablecoins)
  const nonStablePriced = holdings.filter(
    (h) => !h.isStablecoin && h.shareOfTreasuryPct !== null && h.valueUsd !== null
  );
  const topConcentrated = nonStablePriced.reduce<TokenHolding | null>(
    (best, cur) =>
      !best || (cur.shareOfTreasuryPct ?? 0) > (best.shareOfTreasuryPct ?? 0)
        ? cur
        : best,
    null
  );

  let concStatus: PolicyStatus = "PASS";
  let concSummary = "";
  let concAction: string | undefined;
  const concEvidenceIds: string[] = [];

  if (totalValueUsd <= 0) {
    concStatus = "UNKNOWN";
    concSummary = "Treasury has $0 priced holdings; cannot compute asset concentration.";
  } else if (!topConcentrated) {
    concStatus = "PASS";
    concSummary = "100% of priced treasury reserves are held in stablecoins.";
  } else {
    const share = topConcentrated.shareOfTreasuryPct ?? 0;
    concEvidenceIds.push(...topConcentrated.evidenceIds);
    if (share >= thresholds.maxConcentrationPct * 1.5) {
      concStatus = "CRITICAL";
      concSummary = `${topConcentrated.symbol} represents ${share.toFixed(1)}% of total treasury value (limit ${thresholds.maxConcentrationPct}%).`;
      concAction = `Draft a chunked Squads v4 / Jupiter rebalance reducing ${topConcentrated.symbol} below ${thresholds.maxConcentrationPct}%.`;
    } else if (share > thresholds.maxConcentrationPct) {
      concStatus = "WARN";
      concSummary = `${topConcentrated.symbol} is ${share.toFixed(1)}% of treasury, above the ${thresholds.maxConcentrationPct}% single-asset cap.`;
      concAction = `Trim ${topConcentrated.symbol} exposure via TWAP or safe-chunk swap into USDC / T-bill RWAs.`;
    } else {
      concStatus = "PASS";
      concSummary = `Largest non-stable asset (${topConcentrated.symbol}) is ${share < 0.1 ? share.toFixed(3) : share.toFixed(1)}%, within the ${thresholds.maxConcentrationPct}% cap.`;
    }
  }

  const concentrationPolicy: PolicyEvaluation = {
    id: "single_asset_concentration",
    name: "Single-Asset Concentration Policy",
    status: concStatus,
    summary: concSummary,
    thresholdLabel: `<= ${thresholds.maxConcentrationPct}%`,
    actualLabel: topConcentrated
      ? `${topConcentrated.symbol}: ${(topConcentrated.shareOfTreasuryPct ?? 0) < 0.1 ? (topConcentrated.shareOfTreasuryPct ?? 0).toFixed(3) : (topConcentrated.shareOfTreasuryPct ?? 0).toFixed(1)}%`
      : "0%",
    evidenceIds: Array.from(new Set(concEvidenceIds)),
    details: {
      topAssetSymbol: topConcentrated?.symbol ?? null,
      topAssetMint: topConcentrated?.mint ?? null,
      topAssetSharePct: topConcentrated?.shareOfTreasuryPct ?? 0,
    },
    recommendedAction: concAction,
  };

  // Policy 3: Liquidity Exit Risk Policy
  const liquidityChecked = holdings.filter(
    (h) =>
      !h.isStablecoin &&
      h.valueUsd !== null &&
      h.valueUsd >= 100 &&
      h.topPoolLiquidityUsd !== null &&
      h.topPoolLiquidityUsd > 0
  );

  let worstLiquidityRatio = 0;
  let worstLiquidityHolding: TokenHolding | null = null;
  const liquidityEvidenceIds: string[] = [];

  for (const h of liquidityChecked) {
    const ratioPct = ((h.valueUsd ?? 0) / (h.topPoolLiquidityUsd ?? 1)) * 100;
    liquidityEvidenceIds.push(...h.evidenceIds);
    if (ratioPct > worstLiquidityRatio) {
      worstLiquidityRatio = ratioPct;
      worstLiquidityHolding = h;
    }
  }

  let liqStatus: PolicyStatus = "PASS";
  let liqSummary = "";
  let liqAction: string | undefined;

  if (liquidityChecked.length === 0) {
    const hasSignificantNonStable = holdings.some(
      (h) => !h.isStablecoin && (h.valueUsd ?? 0) >= 100
    );
    if (hasSignificantNonStable) {
      liqStatus = "UNKNOWN";
      liqSummary =
        "Top DEX pool liquidity depth unavailable for current non-stable holdings.";
    } else {
      liqStatus = "PASS";
      liqSummary = "No non-stablecoin positions >= $100 face DEX pool exit risk.";
    }
  } else if (worstLiquidityRatio >= thresholds.maxPoolImpactPct * 2.5) {
    // Exposure-weight severity: an illiquid dust position (<1% of treasury
    // and <$100k) is a WARN, not a treasury-level CRITICAL.
    const worstShare = worstLiquidityHolding?.shareOfTreasuryPct ?? 0;
    const worstValue = worstLiquidityHolding?.valueUsd ?? 0;
    const material = worstShare >= 1 || worstValue >= 100_000;
    liqStatus = material ? "CRITICAL" : "WARN";
    liqSummary = `${worstLiquidityHolding?.symbol} position ($${worstValue.toLocaleString("en-US", { maximumFractionDigits: 2 })}, ${worstShare < 0.1 ? worstShare.toFixed(3) : worstShare.toFixed(1)}% of treasury) is ${worstLiquidityRatio.toLocaleString("en-US", { maximumFractionDigits: 1 })}% of its deepest Solana DEX pool ($${(worstLiquidityHolding?.topPoolLiquidityUsd ?? 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}).${material ? "" : " Exposure is immaterial to overall treasury health, but the position cannot be exited at quoted value."}`;
    const cap = worstLiquidityHolding?.safeChunkTradeUsd ?? 0;
    liqAction = `Never market-sell in one clip. Cap each swap tranche to <= ${cap < 1 ? "<$1" : `$${Math.round(cap).toLocaleString("en-US")}`} (10% of pool reserve).`;
  } else if (worstLiquidityRatio > thresholds.maxPoolImpactPct) {
    liqStatus = "WARN";
    liqSummary = `${worstLiquidityHolding?.symbol} holding equals ${worstLiquidityRatio.toFixed(1)}% of top DEX pool reserve (limit ${thresholds.maxPoolImpactPct}%).`;
    liqAction = `Split exit into chunks <= $${Math.round(worstLiquidityHolding?.safeChunkTradeUsd ?? 0).toLocaleString("en-US")} to avoid excessive slippage.`;
  } else {
    liqStatus = "PASS";
    liqSummary = `Deepest non-stable exit (${worstLiquidityHolding?.symbol}) uses only ${worstLiquidityRatio.toFixed(2)}% of top DEX pool liquidity.`;
  }

  const liquidityPolicy: PolicyEvaluation = {
    id: "liquidity_exit_risk",
    name: "Liquidity Exit Risk Policy",
    status: liqStatus,
    summary: liqSummary,
    thresholdLabel: `<= ${thresholds.maxPoolImpactPct}% of top pool`,
    actualLabel: worstLiquidityHolding
      ? `${worstLiquidityHolding.symbol}: ${worstLiquidityRatio.toFixed(2)}%`
      : "0%",
    evidenceIds: Array.from(new Set(liquidityEvidenceIds)),
    details: {
      worstAssetSymbol: worstLiquidityHolding?.symbol ?? null,
      positionToPoolPct: Number(worstLiquidityRatio.toFixed(2)),
      safeChunkTradeUsd: worstLiquidityHolding?.safeChunkTradeUsd ?? null,
    },
    recommendedAction: liqAction,
  };

  // Policy 4: High-FDV Dilution Risk Policy (via CoinGecko /coins/megafilter + token /info)
  const dilutionChecked = holdings.filter(
    (h) => !h.isStablecoin && h.mcapToFdvRatio !== null && (h.valueUsd ?? 0) >= 10
  );
  const worstDilutionHolding = dilutionChecked.reduce<TokenHolding | null>(
    (worst, cur) =>
      !worst || (cur.mcapToFdvRatio ?? 1) < (worst.mcapToFdvRatio ?? 1)
        ? cur
        : worst,
    null
  );

  let fdvStatus: PolicyStatus = "PASS";
  let fdvSummary = "";
  let fdvAction: string | undefined;
  const fdvEvidenceIds = dilutionChecked.flatMap((h) => h.evidenceIds);

  if (dilutionChecked.length === 0) {
    fdvStatus = holdings.some((h) => !h.isStablecoin && (h.valueUsd ?? 0) >= 10)
      ? "UNKNOWN"
      : "PASS";
    fdvSummary =
      fdvStatus === "PASS"
        ? "No non-stable positions exposed to FDV unlock dilution."
        : "MCap/FDV ratio not available from CoinGecko Megafilter for held tokens.";
  } else {
    const ratio = worstDilutionHolding?.mcapToFdvRatio ?? 1;
    if (ratio < 0.2) {
      fdvStatus = "CRITICAL";
      fdvSummary = `${worstDilutionHolding?.symbol} has severe FDV overhang (MCap/FDV = ${(ratio * 100).toFixed(1)}%, >80% supply uncirculated).`;
      fdvAction = `Trim high-FDV holdings (${worstDilutionHolding?.symbol}) ahead of token unlocks to protect DAO purchasing power.`;
    } else if (ratio < thresholds.minMcapFdvRatio) {
      fdvStatus = "WARN";
      fdvSummary = `${worstDilutionHolding?.symbol} MCap/FDV ratio is ${(ratio * 100).toFixed(1)}% (below ${(thresholds.minMcapFdvRatio * 100).toFixed(0)}% safety floor).`;
      fdvAction = `Monitor vesting schedule for ${worstDilutionHolding?.symbol} and diversify excess allocation into liquid stables/RWAs.`;
    } else {
      fdvStatus = "PASS";
      fdvSummary = `Lowest non-stable MCap/FDV ratio (${worstDilutionHolding?.symbol}) is ${(ratio * 100).toFixed(1)}%, indicating low unlock overhang.`;
    }
  }

  const dilutionPolicy: PolicyEvaluation = {
    id: "high_fdv_dilution_risk",
    name: "High-FDV Dilution Risk Policy",
    status: fdvStatus,
    summary: fdvSummary,
    thresholdLabel: `MCap/FDV >= ${(thresholds.minMcapFdvRatio * 100).toFixed(0)}%`,
    actualLabel: worstDilutionHolding
      ? `${worstDilutionHolding.symbol}: ${((worstDilutionHolding.mcapToFdvRatio ?? 0) * 100).toFixed(1)}%`
      : "N/A",
    evidenceIds: Array.from(new Set(fdvEvidenceIds)),
    details: {
      worstAssetSymbol: worstDilutionHolding?.symbol ?? null,
      mcapToFdvRatio: worstDilutionHolding?.mcapToFdvRatio ?? null,
    },
    recommendedAction: fdvAction,
  };

  const policies: PolicyEvaluation[] = [
    runwayPolicy,
    concentrationPolicy,
    liquidityPolicy,
    dilutionPolicy,
  ];

  const overallHealth = worstPolicyStatus(policies.map((p) => p.status));

  return {
    runwayMonths,
    policies,
    overallHealth,
  };
}
