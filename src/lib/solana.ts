import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  KNOWN_STABLECOIN_MINTS,
  KNOWN_TOKEN_METADATA,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { SquadsVaultInfo } from "./types";

type SquadsModule = typeof import("@sqds/multisig");
const SQUADS_PROGRAM_ID_STR = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";

let cachedSquadsPromise: Promise<SquadsModule | null> | null = null;
async function loadSquadsSdk(): Promise<SquadsModule | null> {
  if (!cachedSquadsPromise) {
    cachedSquadsPromise = import("@sqds/multisig").catch(() => null);
  }
  return cachedSquadsPromise;
}

const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);
const PUBLICNODE_RPC_URL = "https://solana-rpc.publicnode.com";
const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const RPC_TIMEOUT_MS = 5_000;
const JUPITER_LITE_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_LITE_SWAP_INSTRUCTIONS_URL =
  "https://lite-api.jup.ag/swap/v1/swap-instructions";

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
    PUBLICNODE_RPC_URL,
    DEFAULT_RPC_URL,
  ].filter((u): u is string => Boolean(u && u.length > 0));
  return Array.from(new Set(candidates));
}

export function getSolanaRpcUrl(): string {
  return getSolanaRpcUrls()[0] ?? DEFAULT_RPC_URL;
}

export function createSolanaConnection(
  rpcUrl = getSolanaRpcUrl(),
  timeoutMs = RPC_TIMEOUT_MS
): Connection {
  return new Connection(rpcUrl, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) =>
      fetch(input, {
        ...(init ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      }),
  });
}

export function getSolanaConnection(): Connection {
  return createSolanaConnection();
}

async function withSolanaRpcFailover<T>(
  operation: (connection: Connection, rpcUrl: string) => Promise<T>,
  explicitConnection?: Connection
): Promise<{ result: T; rpcUrl: string }> {
  if (explicitConnection) {
    const result = await operation(explicitConnection, getSolanaRpcUrl());
    return { result, rpcUrl: getSolanaRpcUrl() };
  }

  const urls = getSolanaRpcUrls();
  let lastError: unknown = null;

  for (const rpcUrl of urls) {
    try {
      const conn = createSolanaConnection(rpcUrl, RPC_TIMEOUT_MS);
      const result = await operation(conn, rpcUrl);
      return { result, rpcUrl };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All Solana Mainnet RPC endpoints failed");
}

export function isValidSolanaAddress(address: string): boolean {
  try {
    new PublicKey(address.trim());
    return true;
  } catch {
    return false;
  }
}

/**
 * Inspects whether a Solana address is a Squads v4 Multisig PDA (and resolves its Vault 0 PDA)
 * or a standard wallet / direct Squads vault PDA.
 */
export async function inspectSquadsOrWallet(
  address: string,
  ledger: EvidenceLedger,
  connection?: Connection
): Promise<{ resolvedVaultAddress: string; squads: SquadsVaultInfo }> {
  const pubkey = new PublicKey(address.trim());

  const {
    result: { info, multisigAccount, vaultPdaAddress },
    rpcUrl: rpcEndpoint,
  } = await withSolanaRpcFailover(async (conn) => {
    const acctInfo = await conn.getAccountInfo(pubkey);
    let msAccount: {
      threshold: number;
      membersCount: number;
      transactionIndex: string;
    } | null = null;
    let vaultAddr: string | null = null;

    if (acctInfo && acctInfo.owner.toBase58() === SQUADS_PROGRAM_ID_STR) {
      const squads = await loadSquadsSdk();
      if (squads) {
        try {
          const decoded = await squads.accounts.Multisig.fromAccountAddress(
            conn,
            pubkey
          );
          const [vaultPda] = squads.getVaultPda({
            multisigPda: pubkey,
            index: 0,
            programId: squads.PROGRAM_ID,
          });
          msAccount = {
            threshold: Number(decoded.threshold),
            membersCount: decoded.members.length,
            transactionIndex: decoded.transactionIndex.toString(),
          };
          vaultAddr = vaultPda.toBase58();
        } catch {
          msAccount = null;
        }
      }
    }
    return { info: acctInfo, multisigAccount: msAccount, vaultPdaAddress: vaultAddr };
  }, connection).catch(() => ({
    result: { info: null, multisigAccount: null, vaultPdaAddress: null },
    rpcUrl: getSolanaRpcUrl(),
  }));

  const isSquadsOwned =
    info !== null && info.owner.toBase58() === SQUADS_PROGRAM_ID_STR;

  if (multisigAccount && vaultPdaAddress) {
    const { threshold, membersCount, transactionIndex } = multisigAccount;

    const evId = ledger.record({
      source: "Solana Mainnet RPC",
      endpoint: `${rpcEndpoint} (Squads v4 Multisig.fromAccountAddress)`,
      label: "Squads v4 Multisig Metadata",
      value: {
        multisigPda: pubkey.toBase58(),
        vaultPda: vaultPdaAddress,
        threshold,
        membersCount,
        transactionIndex,
      },
    });

    return {
      resolvedVaultAddress: vaultPdaAddress,
      squads: {
        isSquadsVaultOrMultisig: true,
        detectedType: "squads_v4_multisig",
        multisigPda: pubkey.toBase58(),
        vaultPda: vaultPdaAddress,
        vaultIndex: 0,
        threshold,
        membersCount,
        transactionIndex,
        evidenceIds: [evId],
      },
    };
  }

  const evId = ledger.record({
    source: "Solana Mainnet RPC",
    endpoint: `${rpcEndpoint} (getAccountInfo)`,
    label: isSquadsOwned ? "Squads v4 Account" : "Treasury Wallet Address",
    value: pubkey.toBase58(),
  });

  return {
    resolvedVaultAddress: pubkey.toBase58(),
    squads: {
      isSquadsVaultOrMultisig: isSquadsOwned,
      detectedType: isSquadsOwned ? "squads_v4_vault" : "standard_wallet",
      vaultPda: pubkey.toBase58(),
      vaultIndex: 0,
      evidenceIds: [evId],
    },
  };
}

/**
 * Fetches live native SOL, SPL Token, and Token-2022 balances from Solana Mainnet RPC
 * with automatic multi-RPC failover.
 */
export async function fetchWalletHoldings(
  vaultAddress: string,
  ledger: EvidenceLedger,
  connection?: Connection
): Promise<RawWalletHolding[]> {
  const pubkey = new PublicKey(vaultAddress.trim());

  const {
    result: [lamports, splAccounts, token2022Accounts],
    rpcUrl: rpcEndpoint,
  } = await withSolanaRpcFailover(
    async (conn) =>
      Promise.all([
        conn.getBalance(pubkey),
        conn.getParsedTokenAccountsByOwner(pubkey, {
          programId: TOKEN_PROGRAM_ID,
        }),
        conn
          .getParsedTokenAccountsByOwner(pubkey, {
            programId: TOKEN_2022_PROGRAM_ID,
          })
          .catch(() => ({ value: [] })),
      ]),
    connection
  );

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
    items: typeof splAccounts.value,
    programLabel: "SPL Token" | "Token-2022"
  ) => {
    for (const item of items) {
      const parsed = item.account.data.parsed as {
        info?: {
          mint?: string;
          tokenAmount?: {
            amount?: string;
            decimals?: number;
            uiAmount?: number | null;
          };
        };
      };
      const mint = parsed?.info?.mint;
      const tokenAmount = parsed?.info?.tokenAmount;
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
        endpoint: `${rpcEndpoint} (getParsedTokenAccountsByOwner:${programLabel})`,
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

  processTokenList(splAccounts.value, "SPL Token");
  processTokenList(token2022Accounts.value, "Token-2022");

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
  connection?: Connection;
  fetchFn?: typeof fetch;
}): Promise<{
  serializedInstructionBase64: string | null;
  unsignedTxBase64: string | null;
  jupiterSwapApiEndpoint: string;
}> {
  const fetchFn = params.fetchFn ?? fetch;
  const vaultPubkey = new PublicKey(params.vaultAddress);
  const feePayerPubkey = params.signerOverride
    ? new PublicKey(params.signerOverride)
    : vaultPubkey;

  const memoInstruction = new TransactionInstruction({
    keys: [{ pubkey: feePayerPubkey, isSigner: true, isWritable: false }],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(params.memoText.slice(0, 240), "utf8"),
  });

  let swapInstructions: TransactionInstruction[] = [];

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

      const collected: TransactionInstruction[] = [];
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
    swapInstructions.length > 0 ? [...swapInstructions, memoInstruction] : [memoInstruction];

  let serializedInstructionBase64: string | null = null;
  let unsignedTxBase64: string | null = null;

  try {
    const {
      result: { blockhash },
    } = await withSolanaRpcFailover(
      (conn) => conn.getLatestBlockhash("confirmed"),
      params.connection
    );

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
