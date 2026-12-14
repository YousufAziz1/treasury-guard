import { CoinGeckoClient, defaultCoinGeckoClient } from "./coingecko";
import {
  COINGECKO_ATTRIBUTION,
  KNOWN_TOKEN_METADATA,
  USDC_MINT,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { buildUnsignedSquadsAndTxPayload } from "./solana";
import {
  fetchJupiterQuote,
  fetchWalletHoldings,
  inspectSquadsOrWallet,
  isValidSolanaAddress,
} from "./solana-rpc";
import { RebalanceDraftRequest, RebalanceDraftResult } from "./types";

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

  if (inputHolding && req.amountUi > inputHolding.amount) {
    allowed = false;
    blockedReason = `Blocked: Treasury holds ${inputHolding.amount} ${inputSymbol}, less than the requested ${req.amountUi} ${inputSymbol}. Reduce the amount.`;
  } else if (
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
        payloadNote: "Blocked by guardrails; no transaction payload generated.",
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
      payloadNote: built.payloadNote,
    },
    blinkActionUrl,
    dialectBlinkUrl,
    attribution: COINGECKO_ATTRIBUTION,
    evidenceLedger: ledger.getAll(),
  };
}
