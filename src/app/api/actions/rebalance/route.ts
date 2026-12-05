import { NextRequest, NextResponse } from "next/server";
import { draftSafeRebalance } from "@/lib/rebalance-service";
import {
  COINGECKO_ATTRIBUTION,
  TREASURY_PRESETS,
  USDC_MINT,
  WSOL_MINT,
} from "@/lib/constants";
import { isValidSolanaAddress } from "@/lib/solana-rpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const ACTION_VERSION = "2.1.3";

function getActionHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
    "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
    "X-Action-Version": ACTION_VERSION,
    "X-Blockchain-Ids": SOLANA_MAINNET_CAIP2,
    "Content-Type": "application/json",
  };
}

export async function OPTIONS() {
  try {
    return new NextResponse(null, {
      status: 204,
      headers: getActionHeaders(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "OPTIONS error" },
      { status: 500, headers: getActionHeaders() }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const treasury = sp.get("treasury") || TREASURY_PRESETS[2].address;
    const inputMint = sp.get("inputMint") || WSOL_MINT;
    const outputMint = sp.get("outputMint") || USDC_MINT;
    const amount = sp.get("amount") || "1";
    const slippageBps = sp.get("slippageBps") || "50";
    const origin = req.nextUrl.origin || "http://localhost:3000";

    const baseHref = `${origin}/api/actions/rebalance?treasury=${encodeURIComponent(
      treasury
    )}&inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(
      outputMint
    )}&slippageBps=${encodeURIComponent(slippageBps)}`;

    const payload = {
      type: "action",
      icon: `${origin}/icon.svg`,
      title: "TreasuryGuard Safe Rebalance (Squads v4 / Jupiter)",
      description: `Zero-hallucination Solana DAO treasury rebalance verified against live DEX pool depth & Jupiter quotes. ${COINGECKO_ATTRIBUTION.text} (${COINGECKO_ATTRIBUTION.url}).`,
      label: `Rebalance ${amount} Token -> USDC`,
      links: {
        actions: [
          {
            type: "transaction",
            label: `Draft Safe Rebalance (${amount})`,
            href: `${baseHref}&amount=${encodeURIComponent(amount)}`,
          },
          {
            type: "transaction",
            label: "Custom Amount Rebalance",
            href: `${baseHref}&amount={amount}`,
            parameters: [
              {
                name: "amount",
                label: "Input token amount (UI units)",
                required: true,
                type: "number",
              },
            ],
          },
        ],
      },
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: getActionHeaders(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate Solana Action metadata",
      },
      { status: 500, headers: getActionHeaders() }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { account?: string };
    const account = body.account?.trim();
    if (!account || !isValidSolanaAddress(account)) {
      return new NextResponse(
        JSON.stringify({
          message: "Missing or invalid signer `account` public key in request body.",
        }),
        { status: 400, headers: getActionHeaders() }
      );
    }

    const sp = req.nextUrl.searchParams;
    const treasury = sp.get("treasury") || account;
    const inputMint = sp.get("inputMint") || WSOL_MINT;
    const outputMint = sp.get("outputMint") || USDC_MINT;
    const amountUi = Number(sp.get("amount") || "1");
    const slippageBps = Number(sp.get("slippageBps") || "50");

    if (!Number.isFinite(amountUi) || amountUi <= 0) {
      return new NextResponse(
        JSON.stringify({ message: "Invalid positive `amount` query parameter." }),
        { status: 400, headers: getActionHeaders() }
      );
    }

    const draft = await draftSafeRebalance(
      {
        treasuryAddress: treasury,
        inputMint,
        outputMint,
        amountUi,
        slippageBps,
      },
      {
        signerOverride: account,
        appUrl: req.nextUrl.origin || "http://localhost:3000",
      }
    );

    if (!draft.allowed || !draft.squadsProposalPayload.unsignedTxBase64) {
      return new NextResponse(
        JSON.stringify({
          message:
            draft.blockedReason ||
            "Rebalance blocked by TreasuryGuard safety policy.",
          attribution: COINGECKO_ATTRIBUTION,
        }),
        { status: 400, headers: getActionHeaders() }
      );
    }

    return new NextResponse(
      JSON.stringify({
        type: "transaction",
        transaction: draft.squadsProposalPayload.unsignedTxBase64,
        message: `${draft.squadsProposalPayload.instructionSummary} | Spread vs CoinGecko: ${
          draft.cgVsJupiterSpreadPct !== null
            ? `${draft.cgVsJupiterSpreadPct}%`
            : "N/A"
        } | ${COINGECKO_ATTRIBUTION.text}`,
      }),
      { status: 200, headers: getActionHeaders() }
    );
  } catch (err) {
    return new NextResponse(
      JSON.stringify({
        message:
          err instanceof Error
            ? err.message
            : "Failed to construct Solana Action transaction",
      }),
      { status: 500, headers: getActionHeaders() }
    );
  }
}
