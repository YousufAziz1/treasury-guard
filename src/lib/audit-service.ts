import { CoinGeckoClient, defaultCoinGeckoClient } from "./coingecko";
import {
  COINGECKO_ATTRIBUTION,
  DEFAULT_AUDIT_THRESHOLDS,
  KNOWN_TOKEN_METADATA,
  USDC_MINT,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { evaluateTreasuryPolicies } from "./policy-engine";
import {
  buildUnsignedSquadsAndTxPayload,
  fetchJupiterQuote,
  fetchWalletHoldings,
  inspectSquadsOrWallet,
  isValidSolanaAddress,
} from "./solana";
import {
  AuditThresholds,
  RebalanceDraftRequest,
  RebalanceDraftResult,
  TokenHolding,
  TreasuryAuditReport,
} from "./types";

/**
 * Performs a complete zero-hallucination TreasuryGuard audit for any Solana wallet or Squads v4 multisig.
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
    const aKnown = a.isNativeSol || a.isStablecoin || Boolean(KNOWN_TOKEN_METADATA[a.mint]) ? 1 : 0;
    const bKnown = b.isNativeSol || b.isStablecoin || Boolean(KNOWN_TOKEN_METADATA[b.mint]) ? 1 : 0;
    if (aKnown !== bKnown) return bKnown - aKnown;
    return b.amount - a.amount;
  });
  const mints = prioritizedHoldings.slice(0, 40).map((h) => h.mint);

  const [pricesSettled, megafilterSettled, rwaSettled] = await Promise.allSettled([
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
  // using Promise.allSettled so any single timeout/failure gracefully degrades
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
        (ev.label.includes(prefix) || ev.endpoint.includes(h.mint)) &&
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

/**
 * Drafts a safe, slippage- & oracle-spread-checked rebalance proposal:
 * 1. Fetches live CoinGecko spot prices + top DEX pool liquidity
 * 2. Fetches live Jupiter Quote API swap output
 * 3. Blocks if Jupiter vs CoinGecko spread exceeds maxPriceSpreadPct (default 2.5%)
 * 4. Generates unsigned Squads v4 vaultTransactionCreate instruction + shareable Solana Blink URL
 */
export async function draftSafeRebalance(
  req: RebalanceDraftRequest,
  options?: {
    cgClient?: CoinGeckoClient;
    signerOverride?: string;
    appUrl?: string;
  }
): Promise<RebalanceDraftResult> {
  if (!isValidSolanaAddress(req.treasuryAddress)) {
    throw new Error(`Invalid treasuryAddress: "${req.treasuryAddress}"`);
  }
  if (!isValidSolanaAddress(req.inputMint) || !isValidSolanaAddress(req.outputMint)) {
    throw new Error("Invalid inputMint or outputMint");
  }
  if (!Number.isFinite(req.amountUi) || req.amountUi <= 0) {
    throw new Error("amountUi must be a positive number");
  }

  const cgClient = options?.cgClient ?? defaultCoinGeckoClient;
  const ledger = new EvidenceLedger();
  const slippageBps = req.slippageBps ?? 50;
  const maxAllowedSpreadPct = req.maxPriceSpreadPct ?? 2.5;
  const appUrl =
    options?.appUrl ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "http://localhost:3000";

  const { resolvedVaultAddress, squads } = await inspectSquadsOrWallet(
    req.treasuryAddress,
    ledger
  );

  // Determine input/output decimals (check on-chain holdings first, fallback to standard decimals)
  const holdings = await fetchWalletHoldings(resolvedVaultAddress, ledger);
  const inputHolding = holdings.find((h) => h.mint === req.inputMint);
  const outputHolding = holdings.find((h) => h.mint === req.outputMint);

  const inputDecimals =
    inputHolding?.decimals ??
    (req.inputMint === WSOL_MINT ? 9 : req.inputMint === USDC_MINT ? 6 : 6);
  const outputDecimals =
    outputHolding?.decimals ??
    (req.outputMint === USDC_MINT ? 6 : req.outputMint === WSOL_MINT ? 9 : 6);

  const inputSymbol =
    inputHolding?.symbol ??
    KNOWN_TOKEN_METADATA[req.inputMint]?.symbol ??
    req.inputMint.slice(0, 6);
  const outputSymbol =
    outputHolding?.symbol ??
    KNOWN_TOKEN_METADATA[req.outputMint]?.symbol ??
    req.outputMint.slice(0, 6);

  const amountRawBig = BigInt(
    Math.max(1, Math.floor(req.amountUi * Math.pow(10, inputDecimals)))
  );
  const amountRaw = amountRawBig.toString();

  const [prices, poolDepth, jupiterQuote] = await Promise.all([
    cgClient.getSolanaTokenPrices([req.inputMint, req.outputMint], ledger),
    cgClient.getTokenTopPools(req.inputMint, ledger),
    fetchJupiterQuote(
      {
        inputMint: req.inputMint,
        outputMint: req.outputMint,
        amountRaw,
        slippageBps,
      },
      ledger
    ),
  ]);

  const cgInputPrice = prices[req.inputMint]?.usd ?? null;
  const cgOutputPrice = prices[req.outputMint]?.usd ?? null;

  const jupiterOutAmountUi =
    Number(jupiterQuote.outAmount) / Math.pow(10, outputDecimals);
  const jupiterPriceImpactPct = Number(jupiterQuote.priceImpactPct ?? "0");

  const expectedOutputAtCgUsd =
    cgInputPrice !== null ? Number((req.amountUi * cgInputPrice).toFixed(4)) : null;
  const jupiterOutValueUsd =
    cgOutputPrice !== null
      ? Number((jupiterOutAmountUi * cgOutputPrice).toFixed(4))
      : null;

  let cgVsJupiterSpreadPct: number | null = null;
  if (
    expectedOutputAtCgUsd !== null &&
    expectedOutputAtCgUsd > 0 &&
    jupiterOutValueUsd !== null
  ) {
    cgVsJupiterSpreadPct = Number(
      (
        ((expectedOutputAtCgUsd - jupiterOutValueUsd) / expectedOutputAtCgUsd) *
        100
      ).toFixed(3)
    );
  }

  const recommendedMaxChunkUsd =
    poolDepth.topPoolLiquidityUsd !== null
      ? Number((poolDepth.topPoolLiquidityUsd * 0.1).toFixed(2))
      : null;

  // Enforce zero-hallucination safety guardrails
  let allowed = true;
  let blockedReason: string | undefined;

  if (
    cgVsJupiterSpreadPct !== null &&
    cgVsJupiterSpreadPct > maxAllowedSpreadPct
  ) {
    allowed = false;
    blockedReason = `Blocked: Jupiter execution value ($${jupiterOutValueUsd?.toFixed(2)}) trails CoinGecko reference valuation ($${expectedOutputAtCgUsd?.toFixed(2)}) by ${cgVsJupiterSpreadPct.toFixed(2)}% (limit ${maxAllowedSpreadPct}%).`;
  } else if (
    recommendedMaxChunkUsd !== null &&
    expectedOutputAtCgUsd !== null &&
    expectedOutputAtCgUsd > recommendedMaxChunkUsd
  ) {
    allowed = false;
    blockedReason = `Blocked: Trade size ($${expectedOutputAtCgUsd.toFixed(2)}) exceeds safe 10% top DEX pool liquidity limit ($${recommendedMaxChunkUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })}). Reduce clip size.`;
  }

  ledger.record({
    source: "Jupiter API",
    endpoint: "policy_engine/rebalance_spread_check",
    label: "CoinGecko vs Jupiter Spread %",
    value: cgVsJupiterSpreadPct ?? "N/A",
    notes: allowed ? "PASSED" : blockedReason,
  });

  const memoText =
    req.memo?.trim() ||
    `TreasuryGuard safe rebalance ${req.amountUi} ${inputSymbol} -> ${outputSymbol} | Powered by CoinGecko API`;

  const nextTxIdx = squads.transactionIndex
    ? BigInt(squads.transactionIndex) + 1n
    : 1n;

  const built = allowed
    ? await buildUnsignedSquadsAndTxPayload({
        vaultAddress: resolvedVaultAddress,
        multisigPda: squads.multisigPda ?? null,
        vaultIndex: squads.vaultIndex ?? 0,
        nextTxIndex: nextTxIdx,
        quote: jupiterQuote,
        memoText,
        signerOverride: options?.signerOverride,
      })
    : {
        serializedInstructionBase64: null,
        unsignedTxBase64: null,
        jupiterSwapApiEndpoint: "https://lite-api.jup.ag/swap/v1/swap-instructions",
      };

  const blinkParams = new URLSearchParams({
    treasury: req.treasuryAddress,
    inputMint: req.inputMint,
    outputMint: req.outputMint,
    amount: String(req.amountUi),
    slippageBps: String(slippageBps),
  });
  const blinkActionUrl = `${appUrl.replace(/\/$/, "")}/api/actions/rebalance?${blinkParams.toString()}`;
  const dialectBlinkUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${blinkActionUrl}`)}`;

  return {
    allowed,
    blockedReason,
    treasuryAddress: req.treasuryAddress,
    inputMint: req.inputMint,
    outputMint: req.outputMint,
    inputSymbol,
    outputSymbol,
    amountUi: req.amountUi,
    amountRaw,
    coingeckoInputPriceUsd: cgInputPrice,
    coingeckoOutputPriceUsd: cgOutputPrice,
    expectedOutputAtCgUsd,
    jupiterOutAmountUi: Number(jupiterOutAmountUi.toFixed(6)),
    jupiterOutValueUsd,
    jupiterPriceImpactPct: Number.isFinite(jupiterPriceImpactPct)
      ? jupiterPriceImpactPct
      : null,
    cgVsJupiterSpreadPct,
    maxAllowedSpreadPct,
    topPoolLiquidityUsd: poolDepth.topPoolLiquidityUsd,
    recommendedMaxChunkUsd,
    squadsProposalPayload: {
      programId: "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf",
      multisigPda: squads.multisigPda ?? null,
      vaultPda: resolvedVaultAddress,
      vaultIndex: squads.vaultIndex ?? 0,
      instructionSummary: `${squads.multisigPda ? "Squads v4 vaultTransactionCreate wrapping " : "Direct "}Jupiter swap ${req.amountUi} ${inputSymbol} -> ~${jupiterOutAmountUi.toFixed(4)} ${outputSymbol}`,
      jupiterSwapApiEndpoint: built.jupiterSwapApiEndpoint,
      serializedInstructionBase64: built.serializedInstructionBase64,
      unsignedTxBase64: built.unsignedTxBase64,
    },
    blinkActionUrl,
    dialectBlinkUrl,
    attribution: COINGECKO_ATTRIBUTION,
    evidenceLedger: ledger.getAll(),
  };
}
