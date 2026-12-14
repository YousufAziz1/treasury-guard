import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import {
  KNOWN_STABLECOIN_MINTS,
  KNOWN_TOKEN_METADATA,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { SquadsVaultInfo } from "./types";

export const SQUADS_PROGRAM_ID_STR =
  "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
export const TOKEN_PROGRAM_ID_STR =
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID_STR =
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const MEMO_PROGRAM_ID_STR =
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

const PUBLICNODE_RPC_URL = "https://solana-rpc.publicnode.com";
const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const RPC_TIMEOUT_MS = 5_000;
export const JUPITER_LITE_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
export const JUPITER_LITE_SWAP_INSTRUCTIONS_URL =
  "https://lite-api.jup.ag/swap/v1/swap-instructions";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SQUADS_MULTISIG_DISCRIMINATOR = [224, 116, 121, 186, 68, 161, 79, 236];

export interface RawWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  rawAmount: string;
  isNativeSol: boolean;
  isStablecoin: boolean;
  tokenProgram: "Native" | "SPL Token" | "Token-2022";
  evidenceId: string;
}

export interface JupiterQuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan?: unknown[];
}

export function getSolanaRpcUrls(): string[] {
  const candidates = [
    process.env.SOLANA_RPC_URL?.trim(),
    DEFAULT_RPC_URL,
    PUBLICNODE_RPC_URL,
  ].filter((u): u is string => Boolean(u && u.length > 0));
  return Array.from(new Set(candidates));
}

export function getSolanaRpcUrl(): string {
  return getSolanaRpcUrls()[0] ?? DEFAULT_RPC_URL;
}

export function decodeBase58(input: string): Buffer | null {
  const str = input.trim();
  if (!str) return null;

  const bytes: number[] = [0];
  for (let i = 0; i < str.length; i++) {
    const value = BASE58_ALPHABET.indexOf(str[i]);
    if (value < 0) return null;

    let carry = value;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  let leadingZeros = 0;
  for (let i = 0; i < str.length && str[i] === "1"; i++) {
    leadingZeros++;
  }

  const out = Buffer.alloc(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[out.length - 1 - i] = bytes[i];
  }
  return out;
}

export function encodeBase58(buf: Uint8Array): string {
  const digits: number[] = [0];
  for (let i = 0; i < buf.length; i++) {
    let carry = buf[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let result = "";
  for (let i = 0; i < buf.length && buf[i] === 0; i++) {
    result += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) {
    result += BASE58_ALPHABET[digits[i]];
  }
  return result;
}

export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== "string") return false;
  const decoded = decodeBase58(address);
  return decoded !== null && decoded.length === 32;
}

/**
 * Pure-JS Squads v4 Vault PDA derivation (zero @solana/web3.js or @sqds/multisig dependency).
 */
export function deriveSquadsVaultPda(
  multisigAddress: string,
  vaultIndex = 0
): string | null {
  const multisigBytes = decodeBase58(multisigAddress);
  const programBytes = decodeBase58(SQUADS_PROGRAM_ID_STR);
  if (
    !multisigBytes ||
    multisigBytes.length !== 32 ||
    !programBytes ||
    programBytes.length !== 32
  ) {
    return null;
  }

  const seeds = [
    Buffer.from("multisig"),
    multisigBytes,
    Buffer.from("vault"),
    Buffer.from([vaultIndex & 0xff]),
  ];
  const marker = Buffer.from("ProgramDerivedAddress");

  for (let nonce = 255; nonce >= 0; nonce--) {
    const hash = createHash("sha256");
    for (const s of seeds) hash.update(s);
    hash.update(Buffer.from([nonce]));
    hash.update(programBytes);
    hash.update(marker);
    const digest = hash.digest();

    let onCurve = true;
    try {
      ed25519.ExtendedPoint.fromHex(digest);
    } catch {
      onCurve = false;
    }
    if (!onCurve) {
      return encodeBase58(digest);
    }
  }

  return null;
}

/**
 * Direct Solana JSON-RPC caller with automatic multi-endpoint failover and 5s timeout.
 */
export async function solanaJsonRpc<T>(
  method: string,
  params: unknown[]
): Promise<{ result: T; rpcUrl: string }> {
  const urls = getSolanaRpcUrls();
  let lastError: unknown = null;

  for (const rpcUrl of urls) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });

      if (!res.ok) {
        throw new Error(`RPC HTTP ${res.status} from ${rpcUrl}`);
      }

      const json = (await res.json()) as {
        result?: T;
        error?: { code?: number; message?: string };
      };

      if (json.error) {
        throw new Error(
          `RPC error ${json.error.code ?? ""}: ${json.error.message ?? "Unknown"}`
        );
      }

      if (json.result === undefined) {
        throw new Error(`RPC returned empty result from ${rpcUrl}`);
      }

      return { result: json.result, rpcUrl };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All Solana Mainnet RPC endpoints failed");
}

function decodeSquadsMultisigBuffer(
  buf: Buffer
): { threshold: number; membersCount: number; transactionIndex: string } | null {
  if (buf.length < 100) return null;
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== SQUADS_MULTISIG_DISCRIMINATOR[i]) return null;
  }

  const threshold = buf.readUInt16LE(72);
  const transactionIndex = buf.readBigUInt64LE(78).toString();
  const hasRentCollector = buf[94] === 1;
  const bumpOffset = hasRentCollector ? 95 + 32 : 95;
  if (buf.length < bumpOffset + 5) return null;
  const membersCount = buf.readUInt32LE(bumpOffset + 1);

  return {
    threshold,
    membersCount,
    transactionIndex,
  };
}

/**
 * Inspects whether a Solana address is a Squads v4 Multisig PDA (and resolves its Vault 0 PDA)
 * or a standard wallet / direct Squads vault PDA using pure-JS RPC & PDA derivation.
 */
export async function inspectSquadsOrWallet(
  address: string,
  ledger: EvidenceLedger
): Promise<{ resolvedVaultAddress: string; squads: SquadsVaultInfo }> {
  const cleanAddr = address.trim();
  if (!isValidSolanaAddress(cleanAddr)) {
    throw new Error(`Invalid Solana public key: "${address}"`);
  }

  type AccountInfoRpcValue = {
    value: {
      owner: string;
      data: [string, string] | string;
    } | null;
  };

  let owner = "11111111111111111111111111111111";
  let rawDataBase64: string | null = null;
  let rpcEndpoint = getSolanaRpcUrl();

  try {
    const rpcRes = await solanaJsonRpc<AccountInfoRpcValue>("getAccountInfo", [
      cleanAddr,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    rpcEndpoint = rpcRes.rpcUrl;
    const val = rpcRes.result?.value;
    if (val) {
      owner = val.owner;
      rawDataBase64 = Array.isArray(val.data) ? val.data[0] : val.data;
    }
  } catch (err) {
    // Never silently audit the wrong address: if we cannot determine whether
    // this is a Squads multisig (whose funds sit in the Vault PDA), fail
    // visibly instead of reporting the multisig account's own balances.
    throw new Error(
      `Could not inspect account ${cleanAddr} on Solana RPC: ${
        err instanceof Error ? err.message : "unknown error"
      }`
    );
  }

  const isSquadsOwned = owner === SQUADS_PROGRAM_ID_STR;

  if (isSquadsOwned && rawDataBase64) {
    const buf = Buffer.from(rawDataBase64, "base64");
    const decodedMs = decodeSquadsMultisigBuffer(buf);

    if (decodedMs) {
      const vaultPdaAddress = deriveSquadsVaultPda(cleanAddr, 0);

      if (vaultPdaAddress) {
        const evId = ledger.record({
          source: "Solana Mainnet RPC",
          endpoint: `${rpcEndpoint} (getAccountInfo + Squads v4 Multisig)`,
          label: "Squads v4 Multisig Metadata",
          value: {
            multisigPda: cleanAddr,
            vaultPda: vaultPdaAddress,
            threshold: decodedMs.threshold,
            membersCount: decodedMs.membersCount,
            transactionIndex: decodedMs.transactionIndex,
          },
        });

        return {
          resolvedVaultAddress: vaultPdaAddress,
          squads: {
            isSquadsVaultOrMultisig: true,
            detectedType: "squads_v4_multisig",
            multisigPda: cleanAddr,
            vaultPda: vaultPdaAddress,
            vaultIndex: 0,
            threshold: decodedMs.threshold,
            membersCount: decodedMs.membersCount,
            transactionIndex: decodedMs.transactionIndex,
            evidenceIds: [evId],
          },
        };
      }
    }
  }

  const evId = ledger.record({
    source: "Solana Mainnet RPC",
    endpoint: `${rpcEndpoint} (getAccountInfo)`,
    label: isSquadsOwned ? "Squads v4 Account" : "Treasury Wallet Address",
    value: cleanAddr,
  });

  return {
    resolvedVaultAddress: cleanAddr,
    squads: {
      isSquadsVaultOrMultisig: isSquadsOwned,
      detectedType: isSquadsOwned ? "squads_v4_vault" : "standard_wallet",
      vaultPda: cleanAddr,
      vaultIndex: 0,
      evidenceIds: [evId],
    },
  };
}

/**
 * Fetches live native SOL, SPL Token, and Token-2022 balances via Solana JSON-RPC
 * with automatic multi-RPC failover.
 */
export async function fetchWalletHoldings(
  vaultAddress: string,
  ledger: EvidenceLedger
): Promise<RawWalletHolding[]> {
  const cleanAddr = vaultAddress.trim();
  if (!isValidSolanaAddress(cleanAddr)) {
    throw new Error(`Invalid Solana vault address: "${vaultAddress}"`);
  }

  type BalanceRpcValue = { value: number };
  type ParsedTokenAccountItem = {
    account: {
      data: {
        parsed?: {
          info?: {
            mint?: string;
            tokenAmount?: {
              amount?: string;
              decimals?: number;
              uiAmount?: number | null;
            };
          };
        };
      };
    };
  };
  type TokenAccountsRpcValue = { value: ParsedTokenAccountItem[] };

  const [balRes, splRes, token2022Res] = await Promise.all([
    solanaJsonRpc<BalanceRpcValue>("getBalance", [
      cleanAddr,
      { commitment: "confirmed" },
    ]),
    solanaJsonRpc<TokenAccountsRpcValue>("getTokenAccountsByOwner", [
      cleanAddr,
      { programId: TOKEN_PROGRAM_ID_STR },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
    solanaJsonRpc<TokenAccountsRpcValue>("getTokenAccountsByOwner", [
      cleanAddr,
      { programId: TOKEN_2022_PROGRAM_ID_STR },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
  ]);

  const rpcEndpoint = balRes.rpcUrl;
  const lamports = balRes.result?.value ?? 0;
  const holdingsMap = new Map<string, RawWalletHolding>();

  const solAmount = lamports / 1e9;
  const solEvId = ledger.record({
    source: "Solana Mainnet RPC",
    endpoint: `${rpcEndpoint} (getBalance)`,
    label: "Native SOL Balance",
    value: solAmount,
  });

  if (solAmount > 0) {
    holdingsMap.set(WSOL_MINT, {
      mint: WSOL_MINT,
      symbol: "SOL",
      name: "Solana",
      decimals: 9,
      amount: solAmount,
      rawAmount: String(lamports),
      isNativeSol: true,
      isStablecoin: false,
      tokenProgram: "Native",
      evidenceId: solEvId,
    });
  }

  const processTokenList = (
    items: ParsedTokenAccountItem[],
    programLabel: "SPL Token" | "Token-2022",
    endpointUsed: string
  ) => {
    for (const item of items) {
      const info = item.account?.data?.parsed?.info;
      const mint = info?.mint;
      const tokenAmount = info?.tokenAmount;
      if (!mint || !tokenAmount) continue;

      const decimals = Number(tokenAmount.decimals ?? 0);
      const rawAmountBigInt = BigInt(tokenAmount.amount ?? "0");
      if (rawAmountBigInt <= 0n) continue;

      const uiAmount =
        typeof tokenAmount.uiAmount === "number"
          ? tokenAmount.uiAmount
          : Number(rawAmountBigInt) / Math.pow(10, decimals);
      if (!Number.isFinite(uiAmount) || uiAmount <= 0) continue;

      const existing = holdingsMap.get(mint);
      if (existing) {
        const combinedRaw = BigInt(existing.rawAmount) + rawAmountBigInt;
        existing.amount += uiAmount;
        existing.rawAmount = combinedRaw.toString();
        continue;
      }

      const known = KNOWN_TOKEN_METADATA[mint];
      const evId = ledger.record({
        source: "Solana Mainnet RPC",
        endpoint: `${endpointUsed} (getTokenAccountsByOwner:${programLabel})`,
        label: `On-Chain Balance (${known?.symbol ?? mint.slice(0, 6)})`,
        value: uiAmount,
        notes: `Mint ${mint}`,
      });

      holdingsMap.set(mint, {
        mint,
        symbol: known?.symbol ?? mint.slice(0, 6),
        name: known?.name ?? `SPL Token (${mint.slice(0, 6)}...)`,
        decimals,
        amount: uiAmount,
        rawAmount: rawAmountBigInt.toString(),
        isNativeSol: false,
        isStablecoin: KNOWN_STABLECOIN_MINTS.has(mint),
        tokenProgram: programLabel,
        evidenceId: evId,
      });
    }
  };

  processTokenList(splRes.result?.value ?? [], "SPL Token", splRes.rpcUrl);
  processTokenList(
    token2022Res.result?.value ?? [],
    "Token-2022",
    token2022Res.rpcUrl
  );

  return Array.from(holdingsMap.values());
}

/**
 * Fetches a live swap quote from Jupiter Aggregator API.
 */
export async function fetchJupiterQuote(
  params: {
    inputMint: string;
    outputMint: string;
    amountRaw: string;
    slippageBps?: number;
  },
  ledger: EvidenceLedger,
  fetchFn: typeof fetch = fetch
): Promise<JupiterQuoteResponse> {
  const slippageBps = params.slippageBps ?? 50;
  const query = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.amountRaw,
    slippageBps: String(slippageBps),
  });
  const url = `${JUPITER_LITE_QUOTE_URL}?${query.toString()}`;
  const res = await fetchFn(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Jupiter Quote API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const quote = (await res.json()) as JupiterQuoteResponse;
  ledger.record({
    source: "Jupiter API",
    endpoint: JUPITER_LITE_QUOTE_URL,
    label: `Jupiter Swap Quote (${params.inputMint.slice(0, 6)} -> ${params.outputMint.slice(0, 6)})`,
    value: {
      inAmount: quote.inAmount,
      outAmount: quote.outAmount,
      priceImpactPct: quote.priceImpactPct,
      slippageBps: quote.slippageBps,
    },
  });

  return quote;
}
