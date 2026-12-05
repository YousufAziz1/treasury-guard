import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TreasuryGuard | Autonomous Solana DAO & Squads v4 Treasury AI Agent",
  description:
    "Zero-hallucination Solana DAO & Squads v4 Multisig Treasury AI Agent powered by CoinGecko API, Solana Mainnet RPC, Jupiter, and Solana Blinks.",
  icons: {
    icon: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#07090F] text-slate-100 antialiased selection:bg-[#9945FF]/30 selection:text-white">
        {children}
      </body>
    </html>
  );
}
