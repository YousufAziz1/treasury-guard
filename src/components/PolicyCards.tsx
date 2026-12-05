"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, ShieldAlert } from "lucide-react";
import { PolicyEvaluation, PolicyStatus } from "@/lib/types";

function statusStyles(status: PolicyStatus) {
  switch (status) {
    case "PASS":
      return {
        badge: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
        border: "border-emerald-500/20 hover:border-emerald-500/40",
        Icon: CheckCircle2,
        iconColor: "text-emerald-400",
      };
    case "WARN":
      return {
        badge: "border-amber-500/30 bg-amber-500/15 text-amber-300",
        border: "border-amber-500/25 hover:border-amber-500/45",
        Icon: AlertTriangle,
        iconColor: "text-amber-400",
      };
    case "CRITICAL":
      return {
        badge: "border-rose-500/40 bg-rose-500/15 text-rose-300",
        border: "border-rose-500/30 hover:border-rose-500/50",
        Icon: ShieldAlert,
        iconColor: "text-rose-400",
      };
    default:
      return {
        badge: "border-slate-500/30 bg-slate-500/15 text-slate-300",
        border: "border-white/10 hover:border-white/20",
        Icon: HelpCircle,
        iconColor: "text-slate-400",
      };
  }
}

export function PolicyCards({
  policies,
  onSelectEvidence,
}: {
  policies: PolicyEvaluation[];
  onSelectEvidence?: (id: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      {policies.map((policy) => {
        const st = statusStyles(policy.status);
        const Icon = st.Icon;
        return (
          <div
            key={policy.id}
            className={`flex flex-col justify-between rounded-xl border bg-[#0E121D] p-4 transition ${st.border}`}
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className={`h-4 w-4 shrink-0 ${st.iconColor}`} />
                  <h3 className="text-sm font-semibold text-white">
                    {policy.name}
                  </h3>
                </div>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${st.badge}`}
                >
                  {policy.status}
                </span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-white/5 bg-[#07090F]/70 p-2.5 text-xs">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Threshold
                  </div>
                  <div className="mt-0.5 font-mono text-slate-300">
                    {policy.thresholdLabel}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Observed
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-white">
                    {policy.actualLabel}
                  </div>
                </div>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-slate-300">
                {policy.summary}
              </p>

              {policy.recommendedAction && (
                <p className="mt-2 rounded-lg border border-white/5 bg-white/[0.02] p-2 text-[11px] leading-relaxed text-slate-400">
                  <span className="font-semibold text-[#14F195]">Action: </span>
                  {policy.recommendedAction}
                </p>
              )}
            </div>

            {policy.evidenceIds.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-white/5 pt-2.5">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  Evidence:
                </span>
                {policy.evidenceIds.slice(0, 6).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectEvidence?.(id)}
                    className="rounded bg-[#8DC63F]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#8DC63F] transition hover:bg-[#8DC63F]/20"
                  >
                    [{id}]
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
