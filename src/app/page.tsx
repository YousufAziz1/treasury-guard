"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ExternalLink,
  Landmark,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { EvidenceLedgerPanel } from "@/components/EvidenceLedgerPanel";
import { PolicyCards } from "@/components/PolicyCards";
import { RebalancePanel } from "@/components/RebalancePanel";
import { WalletConnectButton } from "@/components/WalletConnectButton";
import { COINGECKO_ATTRIBUTION, TREASURY_PRESETS } from "@/lib/constants";
import { PolicyEvaluation, RwaBenchmark, TreasuryAuditReport } from "@/lib/types";

interface MonitorTick {
  cycle: number;
  timestamp: string;
  overallHealth: string;
  totalValueUsd: number;
  runwayMonths: number | null;
  alerts: PolicyEvaluation[];
  rwaBenchmarks?: RwaBenchmark[];
  evidenceCount: number;
}

function formatUsd(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `$${val.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatUsdCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  if (Math.abs(val) >= 1_000_000) {
    return `$${val.toLocaleString("en-US", {
      notation: "compact",
      maximumFractionDigits: 2,
    })}`;
  }
  return formatUsd(val);
}

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "Unpriced";
  if (val >= 1) return `$${val.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (val >= 0.001) return `$${val.toFixed(6)}`;
  return `$${val.toPrecision(4)}`;
}

const DEFAULT_TREASURY_ADDRESS =
  TREASURY_PRESETS.find((p) => p.id === "squads-v4-multisig")?.address ??
  TREASURY_PRESETS[0].address;

export default function HomePage() {
  const [addressInput, setAddressInput] = useState<string>(
    DEFAULT_TREASURY_ADDRESS
  );
  const [monthlyBurnUsd, setMonthlyBurnUsd] = useState<string>("50000");
  const [report, setReport] = useState<TreasuryAuditReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(
    null
  );
  const [connectedWallet, setConnectedWallet] = useState<string | null>(null);
  const [preselectedInputMint, setPreselectedInputMint] = useState<string | undefined>(
    undefined
  );
  const [preselectedAmountUi, setPreselectedAmountUi] = useState<number | undefined>(
    undefined
  );

  // Autonomous 24/7 SSE Monitor state
  const [monitorActive, setMonitorActive] = useState<boolean>(false);
  const [monitorTicks, setMonitorTicks] = useState<MonitorTick[]>([]);
  const eventSourceRef = useRef<EventSource | null>(null);

  const runAudit = useCallback(
    async (targetAddress: string, burnValue = monthlyBurnUsd) => {
      const clean = targetAddress.trim();
      if (!clean) return;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          address: clean,
          monthlyBurnUsd: burnValue || "50000",
        });
        const res = await fetch(`/api/audit?${params.toString()}`);
        const rawText = await res.text();
        let json: Record<string, unknown> = {};
        try {
          json = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
        } catch {
          throw new Error(
            `Audit server returned non-JSON response (HTTP ${res.status}): ${rawText
              .replace(/<[^>]+>/g, " ")
              .trim()
              .slice(0, 140) || "Empty body"}`
          );
        }
        if (!res.ok) {
          throw new Error(
            (typeof json.error === "string" && json.error) ||
              `Audit failed (HTTP ${res.status})`
          );
        }
        setReport(json as unknown as TreasuryAuditReport);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to audit treasury");
      } finally {
        setLoading(false);
      }
    },
    [monthlyBurnUsd]
  );

  // Auto-load the verified Squads v4 Multisig preset on mount for instant <2s inspection
  useEffect(() => {
    void runAudit(DEFAULT_TREASURY_ADDRESS, "50000");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Manage SSE monitor connection
  useEffect(() => {
    if (!monitorActive) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const target = (report?.address || addressInput).trim();
    const params = new URLSearchParams({
      address: target,
      monthlyBurnUsd: monthlyBurnUsd || "50000",
      intervalMs: "25000",
    });
    const es = new EventSource(`/api/monitor/stream?${params.toString()}`);
    eventSourceRef.current = es;

    es.addEventListener("audit_tick", (evt) => {
      try {
        const tick = JSON.parse((evt as MessageEvent).data) as MonitorTick;
        setMonitorTicks((prev) => [tick, ...prev].slice(0, 12));
      } catch {
        // ignore parse errors
      }
    });

    es.onerror = () => {
      // EventSource automatically reconnects unless closed
    };

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [monitorActive, report?.address, addressInput, monthlyBurnUsd]);

  const handleSelectPreset = (addr: string) => {
    setAddressInput(addr);
    // Monitor ticks belong to the previous treasury; reset before re-auditing
    setMonitorActive(false);
    setMonitorTicks([]);
    void runAudit(addr);
  };

  const handleSelectEvidence = (id: string) => {
    setHighlightedEvidenceId(id);
    const el = document.getElementById(`evidence-${id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="min-h-screen bg-[#07090F] text-slate-100">
      {/* Subtle institutional ambient glow */}
      <div className="pointer-events-none fixed inset-x-0 top-0 h-72 bg-gradient-to-b from-[#9945FF]/10 via-[#14F195]/5 to-transparent" />

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#07090F]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#14F195]/30 bg-gradient-to-br from-[#9945FF]/25 to-[#14F195]/20">
              <ShieldCheck className="h-5 w-5 text-[#14F195]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">
                  TreasuryGuard
                </h1>
                <span className="rounded-full border border-[#14F195]/30 bg-[#14F195]/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#14F195]">
                  Solana AI Agent
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Zero-Hallucination DAO &amp; Squads v4 Treasury Risk Monitor
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <a
              href={COINGECKO_ATTRIBUTION.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#8DC63F]/30 bg-[#8DC63F]/10 px-3 py-1.5 text-xs font-medium text-[#8DC63F] transition hover:bg-[#8DC63F]/20"
            >
              <span>{COINGECKO_ATTRIBUTION.text}</span>
              <ExternalLink className="h-3 w-3" />
            </a>

            <WalletConnectButton
              connectedAddress={connectedWallet}
              onConnect={(addr) => setConnectedWallet(addr)}
              onDisconnect={() => setConnectedWallet(null)}
              onUseForAudit={(addr) => {
                setAddressInput(addr);
                void runAudit(addr);
              }}
            />
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Address Input + 3 One-Click Presets */}
        <section className="rounded-xl border border-white/10 bg-[#0E121D] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Inspect Solana DAO Wallet or Squads v4 Multisig
              </h2>
              <p className="text-xs text-slate-400">
                One-click public Solana treasury presets or paste any Mainnet wallet /
                Squads v4 multisig address.
              </p>
            </div>
            {report && (
              <span className="rounded-md border border-white/10 bg-[#07090F] px-2.5 py-1 font-mono text-[11px] text-slate-300">
                Mode:{" "}
                <strong className="text-[#8DC63F]">
                  {report.coingeckoTier === "pro"
                    ? "CoinGecko Pro API"
                    : "CoinGecko Keyless/Demo Fallback"}
                </strong>
              </span>
            )}
          </div>

          {/* 3 Preset Buttons */}
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {TREASURY_PRESETS.map((preset) => {
              const isSelected = addressInput.trim() === preset.address;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.address)}
                  className={`flex flex-col items-start rounded-lg border p-3 text-left transition ${
                    isSelected
                      ? "border-[#14F195]/50 bg-[#14F195]/10"
                      : "border-white/10 bg-[#07090F] hover:border-[#9945FF]/40"
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      {preset.label}
                    </span>
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {preset.badge}
                    </span>
                  </div>
                  <span className="mt-1 text-[11px] text-slate-400">
                    {preset.subtitle}
                  </span>
                  <span className="mt-1.5 font-mono text-[10px] text-slate-500">
                    {preset.address.slice(0, 12)}...{preset.address.slice(-8)}
                  </span>
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAudit(addressInput);
            }}
            className="mt-4 flex flex-col gap-3 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                value={addressInput}
                onChange={(e) => setAddressInput(e.target.value)}
                placeholder="Enter Solana Wallet or Squads v4 Multisig address..."
                className="w-full rounded-lg border border-white/10 bg-[#07090F] py-2 pl-9 pr-3 font-mono text-xs text-white placeholder:text-slate-600 focus:border-[#14F195] focus:outline-none"
                required
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="whitespace-nowrap text-xs text-slate-400">
                Monthly Burn ($):
              </label>
              <input
                type="number"
                min="0"
                step="100"
                value={monthlyBurnUsd}
                onChange={(e) => setMonthlyBurnUsd(e.target.value)}
                className="w-28 rounded-lg border border-white/10 bg-[#07090F] px-3 py-2 font-mono text-xs text-white focus:border-[#14F195] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#14F195] px-5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-[#14F195]/90 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              {loading ? "Auditing On-Chain..." : "Run Live Audit"}
            </button>
          </form>

          {error && (
            <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {error}
            </div>
          )}
        </section>

        {report && (
          <>
            {/* Executive KPI Strip */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-4">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Total Treasury Valuation
                </div>
                <div
                  className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-white"
                  title={formatUsd(report.totalValueUsd)}
                >
                  {formatUsdCompact(report.totalValueUsd)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {report.holdings.length} on-chain assets detected
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-4">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Stablecoin Reserves
                </div>
                <div
                  className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#14F195]"
                  title={formatUsd(report.totalStablecoinUsd)}
                >
                  {formatUsdCompact(report.totalStablecoinUsd)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Runway:{" "}
                  <span className="font-mono text-slate-200">
                    {report.runwayMonths !== null
                      ? `${report.runwayMonths} mo`
                      : "N/A"}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-4">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Overall Policy Health
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <span
                    className={`rounded-lg px-2.5 py-1 font-mono text-sm font-bold ${
                      report.overallHealth === "PASS"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : report.overallHealth === "WARN"
                        ? "bg-amber-500/15 text-amber-300"
                        : report.overallHealth === "CRITICAL"
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-slate-500/15 text-slate-300"
                    }`}
                  >
                    {report.overallHealth}
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-500">
                  4 autonomous risk policies
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-4">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Squads v4 / Vault Status
                </div>
                <div className="mt-1.5 text-sm font-semibold text-purple-300">
                  {report.squads.detectedType === "squads_v4_multisig"
                    ? `Squads v4 (${report.squads.threshold}/${report.squads.membersCount})`
                    : report.squads.detectedType === "squads_v4_vault"
                    ? "Squads v4 Vault"
                    : "Standard Solana Wallet"}
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                  Vault: {report.resolvedVaultAddress}
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-4">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Evidence Provenance
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#8DC63F]">
                  {report.evidenceLedger.length}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Source-traceable citations logged
                </div>
              </div>
            </section>

            {/* 4 Policy Health Cards */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-white">
                  Autonomous Policy Evaluations
                </h2>
                <span className="text-xs text-slate-400">
                  Click any [E#] pill to jump to raw CoinGecko/RPC evidence
                </span>
              </div>
              <PolicyCards
                policies={report.policies}
                onSelectEvidence={handleSelectEvidence}
              />
            </section>

            {/* Treasury Valuation & Onchain Risk Breakdown */}
            <section className="rounded-xl border border-white/10 bg-[#0E121D]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-4">
                <div>
                  <h2 className="text-base font-semibold text-white">
                    Treasury Holdings &amp; CoinGecko Onchain Depth
                  </h2>
                  <p className="text-xs text-slate-400">
                    Showing top {Math.min(30, report.holdings.length)} of{" "}
                    {report.holdings.length} holdings by USD value, enriched with
                    CoinGecko pricing, DEX pool depth, GT score, and Megafilter
                    MCap/FDV. Unpriced dust is excluded from valuation.
                  </p>
                </div>
                <a
                  href={COINGECKO_ATTRIBUTION.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-medium text-[#8DC63F] hover:underline"
                >
                  {COINGECKO_ATTRIBUTION.text}
                </a>
              </div>

              <div className="max-h-[420px] overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-[#07090F] text-[11px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Asset</th>
                      <th className="px-4 py-3">Balance</th>
                      <th className="px-4 py-3">CoinGecko Price</th>
                      <th className="px-4 py-3">Value (USD)</th>
                      <th className="px-4 py-3">Share</th>
                      <th className="px-4 py-3">Top DEX Pool Depth</th>
                      <th className="px-4 py-3">Safe 10% Clip</th>
                      <th className="px-4 py-3">MCap / FDV</th>
                      <th className="px-4 py-3">GT / Top10</th>
                      <th className="px-4 py-3">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {report.holdings.slice(0, 30).map((h) => (
                      <tr key={h.mint} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-white">
                              {h.symbol}
                            </span>
                            {h.isStablecoin && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                Stable
                              </span>
                            )}
                            <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">
                              {h.tokenProgram}
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {h.mint.slice(0, 8)}...{h.mint.slice(-6)}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-200">
                          {h.amount.toLocaleString("en-US", {
                            maximumFractionDigits: 4,
                          })}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-200">
                          {formatPrice(h.priceUsd)}
                        </td>
                        <td className="px-4 py-3 font-mono font-semibold tabular-nums text-white">
                          {formatUsd(h.valueUsd)}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-300">
                          {h.shareOfTreasuryPct !== null
                            ? `${h.shareOfTreasuryPct.toFixed(2)}%`
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-300">
                          {h.topPoolLiquidityUsd !== null
                            ? formatUsd(h.topPoolLiquidityUsd, 0)
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-[#14F195]">
                          {h.safeChunkTradeUsd !== null
                            ? formatUsd(h.safeChunkTradeUsd, 0)
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-300">
                          {h.mcapToFdvRatio !== null
                            ? `${(h.mcapToFdvRatio * 100).toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-400">
                          {h.gtScore !== null ? `GT ${h.gtScore.toFixed(0)}` : "—"}
                          {h.top10HolderPct !== null
                            ? ` · Top10 ${h.top10HolderPct}%`
                            : ""}
                        </td>
                        <td className="px-4 py-3">
                          {!h.isStablecoin && h.amount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setPreselectedInputMint(h.mint);
                                const suggestedUi =
                                  h.safeChunkTradeUsd && h.priceUsd && h.priceUsd > 0
                                    ? Math.min(
                                        h.amount,
                                        Number(
                                          (h.safeChunkTradeUsd / h.priceUsd).toFixed(
                                            4
                                          )
                                        )
                                      )
                                    : Number((h.amount * 0.1).toFixed(4));
                                setPreselectedAmountUi(
                                  suggestedUi > 0 ? suggestedUi : h.amount
                                );
                                document
                                  .getElementById("rebalance-section")
                                  ?.scrollIntoView({ behavior: "smooth" });
                              }}
                              className="rounded border border-[#9945FF]/40 bg-[#9945FF]/15 px-2 py-1 text-[11px] font-medium text-purple-200 hover:bg-[#9945FF]/25"
                            >
                              Rebalance
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Safe Rebalance Action Panel */}
            <section id="rebalance-section">
              <RebalancePanel
                treasuryAddress={report.address}
                holdings={report.holdings}
                preselectedInputMint={preselectedInputMint}
                preselectedAmountUi={preselectedAmountUi}
                connectedWallet={connectedWallet}
              />
            </section>

            {/* 24/7 Autonomous SSE Monitor + CoinGecko RWA Benchmarks */}
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* SSE Monitor */}
              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-5">
                <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
                  <div className="flex items-center gap-2">
                    <Activity
                      className={`h-4 w-4 ${
                        monitorActive
                          ? "animate-pulse text-[#14F195]"
                          : "text-slate-400"
                      }`}
                    />
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Autonomous 24/7 Monitor Loop (SSE)
                      </h2>
                      <p className="text-[11px] text-slate-400">
                        Streams continuous policy alerts from `/api/monitor/stream`
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMonitorActive((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      monitorActive
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                        : "border-[#14F195]/40 bg-[#14F195]/15 text-[#14F195]"
                    }`}
                  >
                    {monitorActive ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> Pause Stream
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> Start 24/7 Monitor
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 max-h-64 space-y-2 overflow-auto">
                  {monitorTicks.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-white/10 p-6 text-center text-xs text-slate-500">
                      Click &ldquo;Start 24/7 Monitor&rdquo; to open a live Server-Sent
                      Events stream watching this treasury every 25s.
                    </div>
                  ) : (
                    monitorTicks.map((t) => (
                      <div
                        key={`${t.cycle}-${t.timestamp}`}
                        className="rounded-lg border border-white/10 bg-[#07090F] p-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-[#14F195]">
                            Cycle #{t.cycle} · {t.overallHealth}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {new Date(t.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="mt-1 text-slate-300">
                          Valuation: {formatUsd(t.totalValueUsd)} · Alerts:{" "}
                          {t.alerts.length} · Evidence: {t.evidenceCount}
                        </div>
                        {t.alerts.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {t.alerts.map((a) => (
                              <span
                                key={a.id}
                                className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300"
                              >
                                {a.name}: {a.status}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* RWA Benchmarks */}
              <div className="rounded-xl border border-white/10 bg-[#0E121D] p-5">
                <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
                  <div className="flex items-center gap-2">
                    <Landmark className="h-4 w-4 text-[#8DC63F]" />
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        RWA Diversification Benchmarks (CoinGecko)
                      </h2>
                      <p className="text-[11px] text-slate-400">
                        Live CoinGecko RWA market benchmarks for idle DAO reserves
                      </p>
                    </div>
                  </div>
                  <TrendingUp className="h-4 w-4 text-[#8DC63F]" />
                </div>

                <div className="mt-3 max-h-64 space-y-2 overflow-auto">
                  {report.rwaBenchmarks.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-white/10 p-6 text-center text-xs text-slate-500">
                      No RWA benchmark rows returned by CoinGecko for this query.
                    </div>
                  ) : (
                    report.rwaBenchmarks.map((rwa) => (
                      <div
                        key={rwa.id}
                        className="flex items-center justify-between rounded-lg border border-white/10 bg-[#07090F] p-3 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-white">
                              {rwa.symbol}
                            </span>
                            <span className="text-slate-400">{rwa.name}</span>
                            <button
                              type="button"
                              onClick={() => handleSelectEvidence(rwa.evidenceId)}
                              className="rounded bg-[#8DC63F]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#8DC63F]"
                            >
                              [{rwa.evidenceId}]
                            </button>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {rwa.category}
                          </div>
                        </div>

                        <div className="text-right font-mono">
                          <div className="flex items-center justify-end gap-2">
                            <span className="text-white">
                              {formatPrice(rwa.priceUsd)}
                            </span>
                            {rwa.priceChange24hPct !== null &&
                              rwa.priceChange24hPct !== undefined && (
                                <span
                                  className={`text-[10px] ${
                                    rwa.priceChange24hPct >= 0
                                      ? "text-emerald-400"
                                      : "text-rose-400"
                                  }`}
                                >
                                  {rwa.priceChange24hPct >= 0 ? "+" : ""}
                                  {rwa.priceChange24hPct.toFixed(2)}%
                                </span>
                              )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {rwa.apyOrYieldPct !== null &&
                            rwa.apyOrYieldPct !== undefined
                              ? `Yield ${rwa.apyOrYieldPct}% · MCap ${formatUsd(
                                  rwa.marketCapUsd,
                                  0
                                )}`
                              : rwa.marketCapUsd
                              ? `MCap ${formatUsd(rwa.marketCapUsd, 0)}`
                              : "—"}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>

            {/* Evidence Provenance Ledger */}
            <section>
              <EvidenceLedgerPanel
                entries={report.evidenceLedger}
                highlightedId={highlightedEvidenceId}
              />
            </section>
          </>
        )}
      </main>

      {/* Mandatory CoinGecko Attribution Footer */}
      <footer className="mt-12 border-t border-white/10 bg-[#0E121D]/60 py-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 text-xs text-slate-400 sm:px-6">
          <div>
            <strong className="text-white">TreasuryGuard</strong> · Autonomous Solana
            DAO &amp; Squads v4 Multisig Treasury AI Agent · Zero Private Keys Held
          </div>
          <a
            href={COINGECKO_ATTRIBUTION.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 font-medium text-[#8DC63F] hover:underline"
          >
            {COINGECKO_ATTRIBUTION.text}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </footer>
    </div>
  );
}
