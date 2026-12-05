import { NextResponse } from "next/server";
import { defaultCoinGeckoClient } from "@/lib/coingecko";
import { COINGECKO_ATTRIBUTION } from "@/lib/constants";
import { EvidenceLedger } from "@/lib/evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    const ledger = new EvidenceLedger();
    const benchmarks = await defaultCoinGeckoClient.getRwaBenchmarks(ledger);
    return NextResponse.json({
      fetchedAt: new Date().toISOString(),
      coingeckoTier: defaultCoinGeckoClient.isPro ? "pro" : "keyless_demo",
      attribution: COINGECKO_ATTRIBUTION,
      benchmarks,
      evidenceLedger: ledger.getAll(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to fetch RWA benchmarks",
        attribution: COINGECKO_ATTRIBUTION,
      },
      { status: 500 }
    );
  }
}
