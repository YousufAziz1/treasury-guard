import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as squads from "@sqds/multisig";
import {
  KNOWN_STABLECOIN_MINTS,
  KNOWN_TOKEN_METADATA,
  WSOL_MINT,
} from "./constants";
import { EvidenceLedger } from "./evidence";
import { SquadsVaultInfo } from "./types";

const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);
const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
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

export function getSolanaRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC_URL;
}

export function getSolanaConnection(): Connection {
  return new Connection(getSolanaRpcUrl(), {
    commitment: "confirmed",
  });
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
  connection = getSolanaConnection()
): Promise<{ resolvedVaultAddress: string; squads: SquadsVaultInfo }> {
  const pubkey = new PublicKey(address.trim());
  const rpcEndpoint = getSolanaRpcUrl();

  let ownerStr = "11111111111111111111111111111111";
  let isSquadsOwned = false;
  try {
    const info = await connection.getAccountInfo(pubkey);
    if (info) {
      ownerStr = info.owner.toBase58();
      isSquadsOwned = ownerStr === squads.PROGRAM_ID.toBase58();
    }
  } catch {
    // Ignore transient accountInfo lookup errors; balance check follows
  }

  if (isSquadsOwned) {
    try {
      const multisigAccount = await squads.accounts.Multisig.fromAccountAddress(
        connection,
        pubkey
      );
      const [vaultPda] = squads.getVaultPda({
        multisigPda: pubkey,
        index: 0,
        programId: squads.PROGRAM_ID,
      });

      const threshold = Number(multisigAccount.threshold);
      const membersCount = multisigAccount.members.length;
      const transactionIndex = multisigAccount.transactionIndex.toString();

      const evId = ledger.record({
        source: "Solana Mainnet RPC",
        endpoint: `${rpcEndpoint} (Squads v4 Multisig.fromAccountAddress)`,
        label: "Squads v4 Multisig Metadata",
        value: {
          multisigPda: pubkey.toBase58(),
          vaultPda: vaultPda.toBase58(),
          threshold,
          membersCount,
          transactionIndex,
        },
      });

      return {
        resolvedVaultAddress: vaultPda.toBase58(),
        squads: {
          isSquadsVaultOrMultisig: true,
          detectedType: "squads_v4_multisig",
          multisigPda: pubkey.toBase58(),
          vaultPda: vaultPda.toBase58(),
          vaultIndex: 0,
          threshold,
          membersCount,
          transactionIndex,
          evidenceIds: [evId],
        },
      };
    } catch {
      // Account is Squads-owned (e.g. a vault PDA directly) rather than a Multisig header
    }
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
 * Fetches live native SOL, SPL Token, and Token-2022 balances from Solana Mainnet RPC.
 */
export async function fetchWalletHoldings(
  vaultAddress: string,
  ledger: EvidenceLedger,
  connection = getSolanaConnection()
): Promise<RawWalletHolding[]> {
  const pubkey = new PublicKey(vaultAddress.trim());
  const rpcEndpoint = getSolanaRpcUrl();

  const [lamports, splAccounts, token2022Accounts] = await Promise.all([
    connection.getBalance(pubkey),
    connection.getParsedTokenAccountsByOwner(pubkey, {
      programId: TOKEN_PROGRAM_ID,
    }),
    connection
      .getParsedTokenAccountsByOwner(pubkey, {
        programId: TOKEN_2022_PROGRAM_ID,
      })
      .catch(() => ({ value: [] })),
  ]);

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
  const connection = params.connection ?? getSolanaConnection();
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
    const { blockhash } = await connection.getLatestBlockhash("confirmed");

    if (params.multisigPda) {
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
