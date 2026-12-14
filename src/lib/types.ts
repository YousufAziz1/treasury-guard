export type EvidenceSource =
  | "CoinGecko API"
  | "Solana Mainnet RPC"
  | "Jupiter API"
  | "Policy Engine";

export interface EvidenceEntry {
  id: string;
  endpoint: string;
  fetchedAt: string;
  value: string | number | boolean | Record<string, unknown>;
  source: EvidenceSource;
  label: string;
  notes?: string;
}

export type PolicyStatus = "PASS" | "WARN" | "CRITICAL" | "UNKNOWN";

export interface PolicyEvaluation {
  id:
    | "stablecoin_runway"
    | "single_asset_concentration"
    | "liquidity_exit_risk"
    | "high_fdv_dilution_risk";
  name: string;
  status: PolicyStatus;
  summary: string;
  thresholdLabel: string;
  actualLabel: string;
  evidenceIds: string[];
  details: Record<string, unknown>;
  recommendedAction?: string;
}

export interface TokenHolding {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  rawAmount: string;
  isNativeSol: boolean;
  isStablecoin: boolean;
  tokenProgram: "Native" | "SPL Token" | "Token-2022";
  priceUsd: number | null;
  priceSource: "simple_token_price" | "onchain_token_price" | "unavailable";
  valueUsd: number | null;
  shareOfTreasuryPct: number | null;
  priceChange24hPct: number | null;
  topPoolLiquidityUsd: number | null;
  topPoolName: string | null;
  topPoolAddress: string | null;
  gtScore: number | null;
  top10HolderPct: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  mcapToFdvRatio: number | null;
  safeChunkTradeUsd: number | null;
  evidenceIds: string[];
}

export interface SquadsVaultInfo {
  isSquadsVaultOrMultisig: boolean;
  detectedType: "squads_v4_multisig" | "squads_v4_vault" | "standard_wallet";
  multisigPda?: string;
  vaultPda?: string;
  vaultIndex?: number;
  threshold?: number;
  membersCount?: number;
  transactionIndex?: string;
  evidenceIds: string[];
}

export interface RwaBenchmark {
  id: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  priceChange24hPct?: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  apyOrYieldPct?: number | null;
  category: string;
  evidenceId: string;
}

export interface AuditThresholds {
  monthlyBurnUsd: number;
  minRunwayMonths: number;
  maxConcentrationPct: number;
  maxPoolImpactPct: number;
  minMcapFdvRatio: number;
}

export interface TreasuryAuditReport {
  address: string;
  resolvedVaultAddress: string;
  auditedAt: string;
  coingeckoTier: "pro" | "keyless_demo";
  attribution: {
    text: string;
    url: string;
  };
  squads: SquadsVaultInfo;
  thresholds: AuditThresholds;
  totalValueUsd: number;
  totalStablecoinUsd: number;
  runwayMonths: number | null;
  overallHealth: PolicyStatus;
  holdings: TokenHolding[];
  policies: PolicyEvaluation[];
  rwaBenchmarks: RwaBenchmark[];
  evidenceLedger: EvidenceEntry[];
}

export interface RebalanceDraftRequest {
  treasuryAddress: string;
  inputMint: string;
  outputMint: string;
  amountUi: number;
  slippageBps?: number;
  maxPriceSpreadPct?: number;
  memo?: string;
}

export interface RebalanceDraftResult {
  allowed: boolean;
  blockedReason?: string;
  treasuryAddress: string;
  inputMint: string;
  outputMint: string;
  inputSymbol: string;
  outputSymbol: string;
  amountUi: number;
  amountRaw: string;
  coingeckoInputPriceUsd: number | null;
  coingeckoOutputPriceUsd: number | null;
  expectedOutputAtCgUsd: number | null;
  jupiterOutAmountUi: number | null;
  jupiterOutValueUsd: number | null;
  jupiterPriceImpactPct: number | null;
  cgVsJupiterSpreadPct: number | null;
  maxAllowedSpreadPct: number;
  topPoolLiquidityUsd: number | null;
  recommendedMaxChunkUsd: number | null;
  squadsProposalPayload: {
    programId: string;
    multisigPda: string | null;
    vaultPda: string;
    vaultIndex: number;
    instructionSummary: string;
    jupiterSwapApiEndpoint: string;
    serializedInstructionBase64: string | null;
    unsignedTxBase64: string | null;
    payloadNote?: string;
  };
  blinkActionUrl: string;
  dialectBlinkUrl: string;
  attribution: {
    text: string;
    url: string;
  };
  evidenceLedger: EvidenceEntry[];
}
