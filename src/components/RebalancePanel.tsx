"use client";

import React, { useEffect, useState } from "react";
import {
  ArrowRightLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { USDC_MINT, USDT_MINT, WSOL_MINT } from "@/lib/constants";
import { RebalanceDraftResult, TokenHolding } from "@/lib/types";

export function RebalancePanel({
  treasuryAddress,
  holdings,
  preselectedInputMint,
  preselectedAmountUi,
  connectedWallet,
}: {
  treasuryAddress: string;
  holdings: TokenHolding[];
  preselectedInputMint?: string;
  preselectedAmountUi?: number;
  connectedWallet: string | null;
}) {
  const nonStableHoldings = holdings.filter((h) => !h.isStablecoin && h.amount > 0);
  const [inputMint, setInputMint] = useState<string>(
    preselectedInputMint || nonStableHoldings[0]?.mint || WSOL_MINT
  );
  const [outputMint, setOutputMint] = useState<string>(USDC_MINT);
  const [amountUi, setAmountUi] = useState<string>(
    preselectedAmountUi ? String(preselectedAmountUi) : "1"
  );
  const [slippageBps, setSlippageBps] = useState<string>("50");
  const [maxSpreadPct, setMaxSpreadPct] = useState<string>("2.5");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RebalanceDraftResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [signStatus, setSignStatus] = useState<string | null>(null);

  // A draft belongs to one treasury: clear it when the audited address changes,
  // and default the amount to something the treasury actually holds.
  useEffect(() => {
    setDraft(null);
    setError(null);
    setSignStatus(null);
    const first = holdings.find((h) => !h.isStablecoin && h.amount > 0);
    if (first) {
      setInputMint(first.mint);
      if (!preselectedAmountUi) {
        setAmountUi(String(first.amount >= 1 ? 1 : Number((first.amount / 2).toFixed(6))));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treasuryAddress]);

  useEffect(() => {
    if (preselectedInputMint) {
      setInputMint(preselectedInputMint);
    }
    if (preselectedAmountUi) {
      setAmountUi(String(preselectedAmountUi));
    }
  }, [preselectedInputMint, preselectedAmountUi]);

  const handleDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSignStatus(null);
    try {
      const res = await fetch("/api/rebalance/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          treasuryAddress,
          inputMint,
          outputMint,
          amountUi: Number(amountUi),
          slippageBps: Number(slippageBps),
          maxPriceSpreadPct: Number(maxSpreadPct),
        }),
      });
      const rawText = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
      } catch {
        throw new Error(
          `Rebalance server returned non-JSON response (HTTP ${res.status}): ${rawText
            .replace(/<[^>]+>/g, " ")
            .trim()
            .slice(0, 140) || "Empty body"}`
        );
      }
      if (!res.ok) {
        throw new Error(
          (typeof json.error === "string" && json.error) ||
            `Failed to draft rebalance (HTTP ${res.status})`
        );
      }
      setDraft(json as unknown as RebalanceDraftResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to draft rebalance");
    } finally {
      setLoading(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors in non-HTTPS contexts
    }
  };

  const handleWalletSignPreview = async () => {
    if (!draft?.squadsProposalPayload.unsignedTxBase64) return;
    const provider = window.solana || window.solflare;
    if (!provider || !provider.signTransaction) {
      setSignStatus("Connect Phantom or Solflare above to preview signing.");
      return;
    }
    try {
      const { Transaction } = await import("@solana/web3.js");
      const bytes = Uint8Array.from(
        atob(draft.squadsProposalPayload.unsignedTxBase64),
        (c) => c.charCodeAt(0)
      );
      const tx = Transaction.from(bytes);
      await provider.signTransaction(tx);
      setSignStatus(
        "Transaction signed locally in wallet (simulation only; not broadcast automatically)."
      );
    } catch (err) {
      setSignStatus(
        err instanceof Error ? err.message : "Wallet signature cancelled."
      );
    }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-[#0E121D] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-[#14F195]" />
            <h2 className="text-base font-semibold text-white">
              Safe Rebalance Action Panel
            </h2>
            <span className="rounded bg-[#9945FF]/15 px-2 py-0.5 text-[10px] font-medium text-purple-300">
              Squads v4 · Jupiter · Blinks
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Cross-checks live Jupiter Swap Quote against CoinGecko spot price &amp; top
            DEX pool liquidity. Blocks execution if spread or pool depth is unsafe.
          </p>
        </div>
      </div>

      <form
        onSubmit={handleDraft}
        className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">
            Sell Token (Input Mint)
          </label>
          <select
            value={inputMint}
            onChange={(e) => setInputMint(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-[#07090F] px-3 py-2 text-xs text-white focus:border-[#14F195] focus:outline-none"
          >
            {nonStableHoldings.length === 0 && (
              <option value={WSOL_MINT}>SOL (Wrapped SOL)</option>
            )}
            {nonStableHoldings.map((h) => (
              <option key={h.mint} value={h.mint}>
                {h.symbol} ({h.amount.toFixed(3)})
              </option>
            ))}
            {!nonStableHoldings.some((h) => h.mint === WSOL_MINT) && (
              <option value={WSOL_MINT}>SOL ({WSOL_MINT.slice(0, 6)}...)</option>
            )}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">
            Buy Stable / Target Mint
          </label>
          <select
            value={outputMint}
            onChange={(e) => setOutputMint(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-[#07090F] px-3 py-2 text-xs text-white focus:border-[#14F195] focus:outline-none"
          >
            <option value={USDC_MINT}>USDC (USD Coin)</option>
            <option value={USDT_MINT}>USDT (Tether)</option>
            <option value={WSOL_MINT}>SOL (Solana)</option>
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">
            Amount (UI Units)
          </label>
          <input
            type="number"
            step="any"
            min="0.0001"
            value={amountUi}
            onChange={(e) => setAmountUi(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-[#07090F] px-3 py-2 font-mono text-xs text-white focus:border-[#14F195] focus:outline-none"
            required
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">
            Max Spread % / Slippage bps
          </label>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="number"
              step="0.1"
              min="0.1"
              value={maxSpreadPct}
              onChange={(e) => setMaxSpreadPct(e.target.value)}
              title="Max allowed CoinGecko vs Jupiter spread %"
              className="w-full rounded-lg border border-white/10 bg-[#07090F] px-2.5 py-2 font-mono text-xs text-white focus:border-[#14F195] focus:outline-none"
            />
            <input
              type="number"
              step="1"
              min="0"
              value={slippageBps}
              onChange={(e) => setSlippageBps(e.target.value)}
              title="Jupiter slippage bps"
              className="w-full rounded-lg border border-white/10 bg-[#07090F] px-2.5 py-2 font-mono text-xs text-white focus:border-[#14F195] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#9945FF] to-[#14F195] px-4 py-2 text-xs font-semibold text-slate-950 transition hover:opacity-90 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {loading ? "Checking Quotes..." : "Draft Safe Rebalance"}
          </button>
        </div>
      </form>

      {error && (
        <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {draft && (
        <div className="mt-5 space-y-4">
          <div
            className={`flex items-start gap-3 rounded-lg border p-3.5 text-xs ${
              draft.allowed
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {draft.allowed ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <div>
              <div className="font-semibold">
                {draft.allowed
                  ? "GUARDRAIL PASSED — Unsigned Squads v4 / Blink Payload Ready"
                  : "REBALANCE BLOCKED BY TREASURYGUARD SAFETY POLICY"}
              </div>
              <div className="mt-1 text-slate-300">
                {draft.allowed
                  ? draft.squadsProposalPayload.instructionSummary
                  : draft.blockedReason}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-white/5 bg-[#07090F] p-3">
              <div className="text-[10px] uppercase text-slate-500">
                CoinGecko Ref Value
              </div>
              <div className="mt-1 font-mono text-sm font-semibold text-white">
                {draft.expectedOutputAtCgUsd !== null
                  ? `$${draft.expectedOutputAtCgUsd.toLocaleString("en-US", {
                      maximumFractionDigits: 2,
                    })}`
                  : "N/A"}
              </div>
            </div>

            <div className="rounded-lg border border-white/5 bg-[#07090F] p-3">
              <div className="text-[10px] uppercase text-slate-500">
                Jupiter Quote Output
              </div>
              <div className="mt-1 font-mono text-sm font-semibold text-[#14F195]">
                {draft.jupiterOutAmountUi !== null
                  ? `${draft.jupiterOutAmountUi.toLocaleString("en-US", {
                      maximumFractionDigits: 4,
                    })} ${draft.outputSymbol}`
                  : "N/A"}
              </div>
            </div>

            <div className="rounded-lg border border-white/5 bg-[#07090F] p-3">
              <div className="text-[10px] uppercase text-slate-500">
                CG vs Jupiter Spread
              </div>
              <div
                className={`mt-1 font-mono text-sm font-semibold ${
                  draft.cgVsJupiterSpreadPct !== null &&
                  draft.cgVsJupiterSpreadPct > draft.maxAllowedSpreadPct
                    ? "text-rose-400"
                    : "text-emerald-400"
                }`}
              >
                {draft.cgVsJupiterSpreadPct !== null
                  ? `${draft.cgVsJupiterSpreadPct}%`
                  : "N/A"}{" "}
                <span className="text-[10px] text-slate-500">
                  (max {draft.maxAllowedSpreadPct}%)
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-white/5 bg-[#07090F] p-3">
              <div className="text-[10px] uppercase text-slate-500">
                Safe 10% Pool Clip
              </div>
              <div className="mt-1 font-mono text-sm font-semibold text-white">
                {draft.recommendedMaxChunkUsd !== null
                  ? `$${draft.recommendedMaxChunkUsd.toLocaleString("en-US", {
                      maximumFractionDigits: 2,
                    })}`
                  : "Unbounded"}
              </div>
            </div>
          </div>

          {draft.allowed && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-white/10 bg-[#07090F] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    Shareable Solana Blink (Actions v2.1.3)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText("blink", draft.blinkActionUrl)}
                      className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedKey === "blink" ? "Copied" : "Copy URL"}
                    </button>
                    <a
                      href={draft.dialectBlinkUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-[#14F195]/30 bg-[#14F195]/10 px-2 py-1 text-[11px] text-[#14F195] hover:bg-[#14F195]/20"
                    >
                      dial.to <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
                <p className="mt-2 break-all rounded bg-black/40 p-2 font-mono text-[11px] text-slate-400">
                  {draft.blinkActionUrl}
                </p>
              </div>

              <div className="rounded-lg border border-white/10 bg-[#07090F] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    {draft.squadsProposalPayload.unsignedTxBase64
                      ? "Unsigned Squads v4 / Solana Tx (Base64)"
                      : "Serialized Instruction Data (Base64)"}
                  </span>
                  <div className="flex items-center gap-2">
                    {draft.squadsProposalPayload.unsignedTxBase64 && (
                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            "tx",
                            draft.squadsProposalPayload.unsignedTxBase64 ?? ""
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedKey === "tx" ? "Copied" : "Copy Base64"}
                      </button>
                    )}
                    {connectedWallet &&
                      draft.squadsProposalPayload.unsignedTxBase64 && (
                        <button
                          type="button"
                          onClick={handleWalletSignPreview}
                          className="rounded border border-[#9945FF]/40 bg-[#9945FF]/15 px-2 py-1 text-[11px] font-medium text-purple-200 hover:bg-[#9945FF]/25"
                        >
                          Sign in Wallet
                        </button>
                      )}
                  </div>
                </div>
                <p className="mt-2 truncate rounded bg-black/40 p-2 font-mono text-[11px] text-slate-400">
                  {draft.squadsProposalPayload.unsignedTxBase64 ||
                    draft.squadsProposalPayload.serializedInstructionBase64 ||
                    "N/A"}
                </p>
                {draft.squadsProposalPayload.payloadNote && (
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    {draft.squadsProposalPayload.payloadNote}
                  </p>
                )}
                {signStatus && (
                  <p className="mt-1.5 text-[11px] text-[#14F195]">{signStatus}</p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
