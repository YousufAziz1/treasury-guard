import { NextRequest, NextResponse } from "next/server";
import { runTreasuryAudit } from "@/lib/audit-service";
import { COINGECKO_ATTRIBUTION, TREASURY_PRESETS } from "@/lib/constants";
import { isValidSolanaAddress } from "@/lib/solana-rpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const address = (sp.get("address") || TREASURY_PRESETS[2].address).trim();
  const monthlyBurnUsd = Number(sp.get("monthlyBurnUsd") || "50000");
  const intervalMs = Math.max(
    10_000,
    Math.min(120_000, Number(sp.get("intervalMs") || "25000"))
  );

  if (!isValidSolanaAddress(address)) {
    return new Response(
      JSON.stringify({ error: `Invalid Solana address: ${address}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      let timer: ReturnType<typeof setInterval> | null = null;

      const sendEvent = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      const runCycle = async (cycleNumber: number) => {
        if (closed) return;
        try {
          const report = await runTreasuryAudit(address, {
            thresholds: {
              monthlyBurnUsd:
                Number.isFinite(monthlyBurnUsd) && monthlyBurnUsd > 0
                  ? monthlyBurnUsd
                  : 50000,
            },
          });

          const alerts = report.policies.filter(
            (p) => p.status === "WARN" || p.status === "CRITICAL"
          );

          sendEvent("audit_tick", {
            cycle: cycleNumber,
            timestamp: report.auditedAt,
            address: report.address,
            overallHealth: report.overallHealth,
            totalValueUsd: report.totalValueUsd,
            totalStablecoinUsd: report.totalStablecoinUsd,
            runwayMonths: report.runwayMonths,
            alerts,
            rwaBenchmarks: report.rwaBenchmarks.slice(0, 4),
            evidenceCount: report.evidenceLedger.length,
            attribution: COINGECKO_ATTRIBUTION,
          });
        } catch (err) {
          sendEvent("monitor_error", {
            cycle: cycleNumber,
            timestamp: new Date().toISOString(),
            message: err instanceof Error ? err.message : "Monitor tick failed",
          });
        }
      };

      let cycle = 1;
      sendEvent("connected", {
        address,
        intervalMs,
        startedAt: new Date().toISOString(),
        attribution: COINGECKO_ATTRIBUTION,
      });

      await runCycle(cycle++);

      timer = setInterval(async () => {
        if (closed) {
          if (timer) clearInterval(timer);
          return;
        }
        await runCycle(cycle++);
      }, intervalMs);

      req.signal.addEventListener("abort", () => {
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Monitor stream error",
        attribution: COINGECKO_ATTRIBUTION,
      },
      { status: 500 }
    );
  }
}
