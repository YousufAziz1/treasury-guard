"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronUp, Database, ExternalLink } from "lucide-react";
import { COINGECKO_ATTRIBUTION } from "@/lib/constants";
import { EvidenceEntry } from "@/lib/types";

export function EvidenceLedgerPanel({
  entries,
  highlightedId,
}: {
  entries: EvidenceEntry[];
  highlightedId?: string | null;
}) {
  const [expanded, setExpanded] = useState(true);
  const [filterSource, setFilterSource] = useState<string>("ALL");

  const filtered =
    filterSource === "ALL"
      ? entries
      : entries.filter((e) => e.source === filterSource);

  return (
    <div className="rounded-xl border border-white/10 bg-[#0E121D]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <Database className="h-4 w-4 text-[#8DC63F]" />
          <h2 className="text-base font-semibold text-white">
            Evidence Provenance Ledger
          </h2>
          <span className="rounded-full border border-[#8DC63F]/30 bg-[#8DC63F]/10 px-2.5 py-0.5 font-mono text-[11px] text-[#8DC63F]">
            {entries.length} Verified Citations
          </span>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={filterSource}
            onChange={(e) => setFilterSource(e.target.value)}
            className="rounded-lg border border-white/10 bg-[#07090F] px-2.5 py-1 text-xs text-slate-300 focus:outline-none"
          >
            <option value="ALL">All Sources ({entries.length})</option>
            <option value="CoinGecko API">CoinGecko API</option>
            <option value="Solana Mainnet RPC">Solana Mainnet RPC</option>
            <option value="Jupiter API">Jupiter API</option>
            <option value="Policy Engine">Policy Engine</option>
          </select>

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#07090F] px-3 py-1 text-xs font-medium text-slate-200 transition hover:border-white/25"
          >
            {expanded ? (
              <>
                Collapse <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                Expand Ledger <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-white/10">
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#07090F] text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">ID</th>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5">Metric / Label</th>
                  <th className="px-4 py-2.5">Endpoint</th>
                  <th className="px-4 py-2.5">Raw Value</th>
                  <th className="px-4 py-2.5">Timestamp (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No {filterSource} evidence entries in this audit yet.
                      Jupiter entries appear after drafting a rebalance.
                    </td>
                  </tr>
                )}
                {filtered.map((entry) => {
                  const isHighlighted = highlightedId === entry.id;
                  return (
                    <tr
                      key={entry.id}
                      id={`evidence-${entry.id}`}
                      className={`transition ${
                        isHighlighted ? "bg-[#8DC63F]/15" : "hover:bg-white/[0.02]"
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#8DC63F]">
                        [{entry.id}]
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium ${
                            entry.source === "CoinGecko API"
                              ? "bg-[#8DC63F]/15 text-[#8DC63F]"
                              : entry.source === "Solana Mainnet RPC"
                              ? "bg-[#9945FF]/15 text-purple-300"
                              : "bg-[#14F195]/15 text-[#14F195]"
                          }`}
                        >
                          {entry.source}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-200">{entry.label}</td>
                      <td className="max-w-xs truncate px-4 py-2.5 font-mono text-[11px] text-slate-400">
                        {entry.endpoint}
                      </td>
                      <td className="max-w-xs truncate px-4 py-2.5 font-mono text-slate-200">
                        {typeof entry.value === "object"
                          ? JSON.stringify(entry.value)
                          : String(entry.value)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-500">
                        {entry.fetchedAt}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-white/10 bg-[#07090F]/60 px-5 py-2.5 text-[11px] text-slate-400">
            <span>Zero mocked or fabricated numbers — every figure above is directly traceable.</span>
            <a
              href={COINGECKO_ATTRIBUTION.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[#8DC63F] hover:underline"
            >
              {COINGECKO_ATTRIBUTION.text}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
