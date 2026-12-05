import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runTreasuryAudit } from "@/lib/audit-service";
import { COINGECKO_ATTRIBUTION } from "@/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const auditQuerySchema = z.object({
  address: z.string().min(32).max(64),
  monthlyBurnUsd: z.coerce.number().positive().optional(),
  minRunwayMonths: z.coerce.number().positive().optional(),
  maxConcentrationPct: z.coerce.number().min(1).max(100).optional(),
  maxPoolImpactPct: z.coerce.number().min(0.1).max(100).optional(),
  minMcapFdvRatio: z.coerce.number().min(0.01).max(1).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const parsed = auditQuerySchema.safeParse({
      address: sp.get("address") ?? "",
      monthlyBurnUsd: sp.get("monthlyBurnUsd") ?? undefined,
      minRunwayMonths: sp.get("minRunwayMonths") ?? undefined,
      maxConcentrationPct: sp.get("maxConcentrationPct") ?? undefined,
      maxPoolImpactPct: sp.get("maxPoolImpactPct") ?? undefined,
      minMcapFdvRatio: sp.get("minMcapFdvRatio") ?? undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid audit parameters",
          details: parsed.error.flatten(),
          attribution: COINGECKO_ATTRIBUTION,
        },
        { status: 400 }
      );
    }

    const { address, ...thresholds } = parsed.data;
    const report = await runTreasuryAudit(address, { thresholds });
    return NextResponse.json(report, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to audit treasury",
        attribution: COINGECKO_ATTRIBUTION,
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = auditQuerySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid audit payload",
          details: parsed.error.flatten(),
          attribution: COINGECKO_ATTRIBUTION,
        },
        { status: 400 }
      );
    }

    const { address, ...thresholds } = parsed.data;
    const report = await runTreasuryAudit(address, { thresholds });
    return NextResponse.json(report, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to audit treasury",
        attribution: COINGECKO_ATTRIBUTION,
      },
      { status: 500 }
    );
  }
}
