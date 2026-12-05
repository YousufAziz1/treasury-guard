import {
  KNOWN_STABLECOIN_MINTS,
  KNOWN_TOKEN_METADATA,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { SquadsVaultInfo } from "./types";

type Web3Module = typeof import("@solana/web3.js");
type SquadsModule = typeof import("@sqds/multisig");

const SQUADS_PROGRAM_ID_STR = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
const TOKEN_PROGRAM_ID_STR = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID_STR = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MEMO_PROGRAM_ID_STR = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

const PUBLICNODE_RPC_URL = "https://solana-rpc.publicnode.com";
const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const RPC_TIMEOUT_MS = 5_000;
const JUPITER_LITE_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_LITE_SWAP_INSTRUCTIONS_URL =
  "https://lite-api.jup.ag/swap/v1/swap-instructions";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SQUADS_MULTISIG_DISCRIMINATOR = [224, 116, 121, 186, 68, 161, 79, 236];

let cachedWeb3Promise: Promise<Web3Module | null> | null = null;
async function loadWeb3(): Promise<Web3Module | null> {
  if (!cachedWeb3Promise) {
    cachedWeb3Promise = import("@solana/web3.js").catch(() => null);
  }
  return cachedWeb3Promise;
}

let cachedSquadsPromise: Promise<SquadsModule | null> | null = null;
async function loadSquadsSdk(): Promise<SquadsModule | null> {
  if (!cachedSquadsPromise) {
    cachedSquadsPromise = import("@sqds/multisig").catch(() => null);
  }
  return cachedSquadsPromise;
}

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

/**
 * Pure-JS Base58 decoder (no native or heavy SDK dependencies at module load).
 */
function decodeBase58(input: string): Uint8Array | null {
  const str = input.trim();
  if (!str) return null;

  const bytes: number[] = [0];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const value = BASE58_ALPHABET.indexOf(ch);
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

  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[out.length - 1 - i] = bytes[i];
  }
  return out;
}

export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== "string") return false;
  const decoded = decodeBase58(address);
  return decoded !== null && decoded.length === 32;
}

/**
 * Direct Solana JSON-RPC caller with automatic multi-endpoint failover and 5s timeout.
 */
async function solanaJsonRpc<T>(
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
 * or a standard wallet / direct Squads vault PDA.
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
  } catch {
    // Gracefully continue with standard wallet assumption if accountInfo lookup fails
  }

  const isSquadsOwned = owner === SQUADS_PROGRAM_ID_STR;

  if (isSquadsOwned && rawDataBase64) {
    const buf = Buffer.from(rawDataBase64, "base64");
    const decodedMs = decodeSquadsMultisigBuffer(buf);

    if (decodedMs) {
      let vaultPdaAddress: string | null = null;
      const web3 = await loadWeb3();
      if (web3) {
        try {
          const [vaultPda] = web3.PublicKey.findProgramAddressSync(
            [
              Buffer.from("multisig"),
              new web3.PublicKey(cleanAddr).toBuffer(),
              Buffer.from("vault"),
              Buffer.from([0]),
            ],
            new web3.PublicKey(SQUADS_PROGRAM_ID_STR)
          );
          vaultPdaAddress = vaultPda.toBase58();
        } catch {
          vaultPdaAddress = null;
        }
      }

      if (!vaultPdaAddress) {
        const squads = await loadSquadsSdk();
        if (squads && web3) {
          try {
            const [vaultPda] = squads.getVaultPda({
              multisigPda: new web3.PublicKey(cleanAddr),
              index: 0,
              programId: squads.PROGRAM_ID,
            });
            vaultPdaAddress = vaultPda.toBase58();
          } catch {
            vaultPdaAddress = null;
          }
        }
      }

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
 * with automatic multi-RPC failover (zero native/ESM dependencies).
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
    ]).catch(() => ({
      result: { value: [] as ParsedTokenAccountItem[] },
      rpcUrl: getSolanaRpcUrl(),
    })),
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

/**
 * Builds an unsigned Squads v4 proposal instruction or unsigned Solana transaction.
 * Lazily loads @solana/web3.js and @sqds/multisig inside try/catch so serverless cold starts never fail.
 * TreasuryGuard NEVER holds private keys or signs transactions.
 */
export async function buildUnsignedSquadsAndTxPayload(params: {
  vaultAddress: string;
  multisigPda?: string | null;
  vaultIndex?: number;
  nextTxIndex?: bigint;
  quote: JupiterQuoteResponse;
  memoText: string;
  signerOverride?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  serializedInstructionBase64: string | null;
  unsignedTxBase64: string | null;
  jupiterSwapApiEndpoint: string;
}> {
  const fetchFn = params.fetchFn ?? fetch;
  const memoBytes = Buffer.from(params.memoText.slice(0, 240), "utf8");
  const web3 = await loadWeb3();

  if (!web3) {
    return {
      serializedInstructionBase64: memoBytes.toString("base64"),
      unsignedTxBase64: null,
      jupiterSwapApiEndpoint: JUPITER_LITE_SWAP_INSTRUCTIONS_URL,
    };
  }

  const { PublicKey, Transaction, TransactionInstruction, TransactionMessage } =
    web3;
  const vaultPubkey = new PublicKey(params.vaultAddress);
  const feePayerPubkey = params.signerOverride
    ? new PublicKey(params.signerOverride)
    : vaultPubkey;

  const memoInstruction = new TransactionInstruction({
    keys: [{ pubkey: feePayerPubkey, isSigner: true, isWritable: false }],
    programId: new PublicKey(MEMO_PROGRAM_ID_STR),
    data: memoBytes,
  });

  let swapInstructions: InstanceType<typeof TransactionInstruction>[] = [];

  // Attempt to retrieve real Jupiter swap instructions for the vault/signer
  try {
    const swapRes = await fetchFn(JUPITER_LITE_SWAP_INSTRUCTIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteResponse: params.quote,
        userPublicKey: feePayerPubkey.toBase58(),
        wrapAndUnwrapSol: true,
      }),
      signal: AbortSignal.timeout(5_000),
    });

    if (swapRes.ok) {
      const json = (await swapRes.json()) as {
        setupInstructions?: Array<{
          programId: string;
          accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
          data: string;
        }>;
        swapInstruction?: {
          programId: string;
          accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
          data: string;
        };
      };

      const decodeIx = (raw: {
        programId: string;
        accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
        data: string;
      }) =>
        new TransactionInstruction({
          programId: new PublicKey(raw.programId),
          keys: raw.accounts.map((a) => ({
            pubkey: new PublicKey(a.pubkey),
            isSigner: a.isSigner,
            isWritable: a.isWritable,
          })),
          data: Buffer.from(raw.data, "base64"),
        });

      const collected: InstanceType<typeof TransactionInstruction>[] = [];
      for (const setup of json.setupInstructions ?? []) {
        collected.push(decodeIx(setup));
      }
      if (json.swapInstruction) {
        collected.push(decodeIx(json.swapInstruction));
      }
      if (collected.length > 0) {
        swapInstructions = collected;
      }
    }
  } catch {
    // Graceful fallback below: memo instruction carries verified rebalance intent
  }

  const innerInstructions =
    swapInstructions.length > 0
      ? [...swapInstructions, memoInstruction]
      : [memoInstruction];

  let serializedInstructionBase64: string | null = null;
  let unsignedTxBase64: string | null = null;

  try {
    const {
      result: { value },
    } = await solanaJsonRpc<{ value: { blockhash: string } }>(
      "getLatestBlockhash",
      [{ commitment: "confirmed" }]
    );
    const blockhash = value.blockhash;
    const squads = params.multisigPda ? await loadSquadsSdk() : null;

    if (params.multisigPda && squads) {
      const multisigPubkey = new PublicKey(params.multisigPda);
      const innerMsg = new TransactionMessage({
        payerKey: vaultPubkey,
        recentBlockhash: blockhash,
        instructions: innerInstructions,
      });
      const vaultTxIx = squads.instructions.vaultTransactionCreate({
        multisigPda: multisigPubkey,
        transactionIndex: params.nextTxIndex ?? 1n,
        creator: feePayerPubkey,
        vaultIndex: params.vaultIndex ?? 0,
        ephemeralSigners: 0,
        transactionMessage: innerMsg,
        memo: params.memoText.slice(0, 120),
      });
      serializedInstructionBase64 = Buffer.from(vaultTxIx.data).toString("base64");

      try {
        const tx = new Transaction({
          feePayer: feePayerPubkey,
          recentBlockhash: blockhash,
        }).add(vaultTxIx);
        unsignedTxBase64 = tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64");
      } catch {
        const compactVaultIx = squads.instructions.vaultTransactionCreate({
          multisigPda: multisigPubkey,
          transactionIndex: params.nextTxIndex ?? 1n,
          creator: feePayerPubkey,
          vaultIndex: params.vaultIndex ?? 0,
          ephemeralSigners: 0,
          transactionMessage: new TransactionMessage({
            payerKey: vaultPubkey,
            recentBlockhash: blockhash,
            instructions: [memoInstruction],
          }),
          memo: params.memoText.slice(0, 120),
        });
        const fallbackTx = new Transaction({
          feePayer: feePayerPubkey,
          recentBlockhash: blockhash,
        }).add(compactVaultIx);
        unsignedTxBase64 = fallbackTx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64");
      }
    } else {
      serializedInstructionBase64 = Buffer.from(
        innerInstructions[0].data
      ).toString("base64");
      try {
        const tx = new Transaction({
          feePayer: feePayerPubkey,
          recentBlockhash: blockhash,
        }).add(...innerInstructions);
        unsignedTxBase64 = tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64");
      } catch {
        const fallbackTx = new Transaction({
          feePayer: feePayerPubkey,
          recentBlockhash: blockhash,
        }).add(memoInstruction);
        unsignedTxBase64 = fallbackTx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64");
      }
    }
  } catch {
    serializedInstructionBase64 = Buffer.from(
      innerInstructions[0].data
    ).toString("base64");
  }

  return {
    serializedInstructionBase64,
    unsignedTxBase64,
    jupiterSwapApiEndpoint: JUPITER_LITE_SWAP_INSTRUCTIONS_URL,
  };
}
