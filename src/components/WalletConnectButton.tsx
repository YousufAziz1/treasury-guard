"use client";

import React, { useState } from "react";
import { Wallet, LogOut } from "lucide-react";

interface SolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toString(): string };
  connect: () => Promise<{ publicKey: { toString(): string } }>;
  disconnect?: () => Promise<void>;
  signTransaction?: (tx: unknown) => Promise<unknown>;
}

declare global {
  interface Window {
    solana?: SolanaProvider;
    solflare?: SolanaProvider;
  }
}

export function WalletConnectButton({
  connectedAddress,
  onConnect,
  onDisconnect,
  onUseForAudit,
}: {
  connectedAddress: string | null;
  onConnect: (address: string, providerName: string) => void;
  onDisconnect: () => void;
  onUseForAudit?: (address: string) => void;
}) {
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      const provider = window.solana || window.solflare;
      if (!provider) {
        setError("Install Phantom or Solflare extension to connect.");
        return;
      }
      const res = await provider.connect();
      const pubkey = res?.publicKey?.toString() || provider.publicKey?.toString();
      if (!pubkey) {
        setError("Wallet connected without a public key.");
        return;
      }
      const label = provider.isPhantom
        ? "Phantom"
        : provider.isSolflare
        ? "Solflare"
        : "Solana Wallet";
      onConnect(pubkey, label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet connection cancelled");
    } finally {
      setConnecting(false);
    }
  };

  if (connectedAddress) {
    return (
      <div className="flex items-center gap-2">
        {onUseForAudit && (
          <button
            type="button"
            onClick={() => onUseForAudit(connectedAddress)}
            className="rounded-lg border border-[#14F195]/30 bg-[#14F195]/10 px-2.5 py-1.5 text-xs font-medium text-[#14F195] transition hover:bg-[#14F195]/20"
          >
            Audit Wallet
          </button>
        )}
        <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0E121D] px-3 py-1.5 text-xs">
          <span className="h-2 w-2 rounded-full bg-[#14F195]" />
          <span className="font-mono text-slate-200">
            {connectedAddress.slice(0, 4)}...{connectedAddress.slice(-4)}
          </span>
          <button
            type="button"
            onClick={onDisconnect}
            title="Disconnect wallet"
            className="ml-1 text-slate-400 transition hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        onClick={handleConnect}
        disabled={connecting}
        className="inline-flex items-center gap-2 rounded-lg border border-[#9945FF]/40 bg-[#9945FF]/15 px-3 py-1.5 text-xs font-medium text-purple-200 transition hover:border-[#9945FF]/70 hover:bg-[#9945FF]/25 disabled:opacity-50"
      >
        <Wallet className="h-3.5 w-3.5 text-[#9945FF]" />
        {connecting ? "Connecting..." : "Connect Phantom / Solflare"}
      </button>
      {error && <span className="mt-1 text-[11px] text-amber-400">{error}</span>}
    </div>
  );
}
