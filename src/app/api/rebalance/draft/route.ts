import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { draftSafeRebalance } from "@/lib/rebalance-service";
import { COINGECKO_ATTRIBUTION } from "@/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const draftSchema = z.object({
  treasuryAddress: z.string().min(32).max(64),
  inputMint: z.string().min(32).max(64),
  outputMint: z.string().min(32).max(64),
  amountUi: z.coerce.number().positive(),
  slippageBps: z.coerce.number().int().min(1).max(2000).optional(),
  maxPriceSpreadPct: z.coerce.number().min(0.1).max(50).optional(),
  memo: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = draftSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid rebalance draft payload",
          details: parsed.error.flatten(),
          attribution: COINGECKO_ATTRIBUTION,
        },
        { status: 400 }
      );
    }

    const origin =
      req.nextUrl.origin ||
      process.env.NEXT_PUBLIC_APP_URL ||
      "http://localhost:3000";

    const result = await draftSafeRebalance(parsed.data, { appUrl: origin });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to draft rebalance",
        attribution: COINGECKO_ATTRIBUTION,
      },
      { status: 500 }
    );
  }
}
