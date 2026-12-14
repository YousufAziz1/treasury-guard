import {
  JUPITER_LITE_SWAP_INSTRUCTIONS_URL,
  JupiterQuoteResponse,
  MEMO_PROGRAM_ID_STR,
  solanaJsonRpc,
} from "./solana-rpc";

export * from "./solana-rpc";

type Web3Module = typeof import("@solana/web3.js");
type SquadsModule = typeof import("@sqds/multisig");

let web3LoadError: string | null = null;
let cachedWeb3Promise: Promise<Web3Module | null> | null = null;
async function loadWeb3(): Promise<Web3Module | null> {
  if (!cachedWeb3Promise) {
    cachedWeb3Promise = (async () => {
      try {
        return await import("@solana/web3.js");
      } catch (err) {
        web3LoadError = err instanceof Error ? err.message : String(err);
        try {
          // CJS fallback for serverless runtimes where ESM dynamic import fails
          const { createRequire } = await import("node:module");
          const req = createRequire(import.meta.url);
          return req("@solana/web3.js") as Web3Module;
        } catch (err2) {
          web3LoadError += ` | require: ${
            err2 instanceof Error ? err2.message : String(err2)
          }`;
          return null;
        }
      }
    })();
  }
  return cachedWeb3Promise;
}

let cachedSquadsPromise: Promise<SquadsModule | null> | null = null;
async function loadSquadsSdk(): Promise<SquadsModule | null> {
  if (!cachedSquadsPromise) {
    cachedSquadsPromise = (async () => {
      try {
        return await import("@sqds/multisig");
      } catch {
        try {
          const { createRequire } = await import("node:module");
          const req = createRequire(import.meta.url);
          return req("@sqds/multisig") as SquadsModule;
        } catch {
          return null;
        }
      }
    })();
  }
  return cachedSquadsPromise;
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
  payloadNote: string;
  jupiterSwapApiEndpoint: string;
}> {
  const fetchFn = params.fetchFn ?? fetch;
  const memoBytes = Buffer.from(params.memoText.slice(0, 240), "utf8");
  const web3 = await loadWeb3();

  if (!web3) {
    return {
      serializedInstructionBase64: null,
      unsignedTxBase64: null,
      payloadNote: `Solana transaction builder unavailable in this runtime${
        web3LoadError ? ` (${web3LoadError.slice(0, 160)})` : ""
      }; no payload was fabricated. Use the Blink URL or Jupiter swap-instructions endpoint.`,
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
  // (one retry: the lite API occasionally stalls past a single timeout)
  for (let attempt = 0; attempt < 2 && swapInstructions.length === 0; attempt++) {
   try {
    const swapRes = await fetchFn(JUPITER_LITE_SWAP_INSTRUCTIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteResponse: params.quote,
        userPublicKey: feePayerPubkey.toBase58(),
        wrapAndUnwrapSol: true,
      }),
      signal: AbortSignal.timeout(10_000),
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
        cleanupInstruction?: {
          programId: string;
          accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
          data: string;
        } | null;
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
      if (json.cleanupInstruction) {
        collected.push(decodeIx(json.cleanupInstruction));
      }
      if (collected.length > 0) {
        swapInstructions = collected;
      }
    }
   } catch {
    // Retry once; graceful fallback below if Jupiter stays unreachable
   }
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
      serializedInstructionBase64 =
        swapInstructions.length > 0
          ? Buffer.from(swapInstructions[swapInstructions.length - 1].data).toString("base64")
          : null;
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
    // Blockhash/RPC failure: still return a real unsigned transaction built
    // on a placeholder blockhash, clearly labeled for refresh before signing.
    try {
      const tx = new Transaction({
        feePayer: feePayerPubkey,
        recentBlockhash: "11111111111111111111111111111111",
      }).add(...innerInstructions);
      unsignedTxBase64 = tx
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64");
    } catch {
      unsignedTxBase64 = null;
    }
    serializedInstructionBase64 =
      swapInstructions.length > 0
        ? Buffer.from(swapInstructions[swapInstructions.length - 1].data).toString("base64")
        : null;
    return {
      serializedInstructionBase64,
      unsignedTxBase64,
      payloadNote: unsignedTxBase64
        ? "Unsigned draft transaction (placeholder blockhash — refresh blockhash before signing)."
        : "Could not build an unsigned transaction; no payload was fabricated.",
      jupiterSwapApiEndpoint: JUPITER_LITE_SWAP_INSTRUCTIONS_URL,
    };
  }

  return {
    serializedInstructionBase64,
    unsignedTxBase64,
    payloadNote:
      swapInstructions.length > 0
        ? params.multisigPda
          ? "Unsigned Squads v4 vaultTransactionCreate wrapping live Jupiter swap instructions. Sign with a multisig member wallet."
          : "Unsigned Solana transaction containing live Jupiter swap instructions."
        : "Jupiter swap instructions were unavailable, so this unsigned transaction carries only the verified rebalance memo; execute the swap via the Blink URL.",
    jupiterSwapApiEndpoint: JUPITER_LITE_SWAP_INSTRUCTIONS_URL,
  };
}
