import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      hasCoinGeckoKey: Boolean(process.env.COINGECKO_PRO_API_KEY?.trim()),
      hasSolanaRpc: Boolean(process.env.SOLANA_RPC_URL?.trim()),
      nodeVersion: process.version,
    },
    { status: 200 }
  );
}
