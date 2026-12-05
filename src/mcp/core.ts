import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runTreasuryAudit } from "@/lib/audit-service";
import { draftSafeRebalance } from "@/lib/rebalance-service";
import { defaultCoinGeckoClient } from "@/lib/coingecko";
import { COINGECKO_ATTRIBUTION, USDC_MINT, WSOL_MINT } from "@/lib/constants";
import { EvidenceLedger } from "@/lib/evidence";

/**
 * Creates a TreasuryGuard MCP server instance exposing all 4 zero-hallucination tools:
 * - audit_solana_treasury
 * - check_policy_breaches
 * - draft_safe_rebalance
 * - get_rwa_benchmarks
 */
export function createTreasuryGuardMcpServer(): McpServer {
  const server = new McpServer({
    name: "treasury-guard",
    version: "1.0.0",
  });

  server.registerTool(
    "audit_solana_treasury",
    {
      title: "Audit Solana Treasury",
      description:
        "Performs a live zero-hallucination audit of any public Solana wallet or Squads v4 multisig treasury using Solana Mainnet RPC and CoinGecko API data, returning valuation, 4 policy checks, RWA benchmarks, and full Evidence Provenance Ledger.",
      inputSchema: {
        address: z
          .string()
          .min(32)
          .max(64)
          .describe("Solana wallet or Squads v4 multisig public key"),
        monthlyBurnUsd: z
          .number()
          .positive()
          .optional()
          .describe("Monthly DAO operational burn in USD (default 50000)"),
      },
    },
    async ({ address, monthlyBurnUsd }) => {
      const report = await runTreasuryAudit(address, {
        thresholds: monthlyBurnUsd ? { monthlyBurnUsd } : undefined,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                attribution: COINGECKO_ATTRIBUTION,
                report,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerTool(
    "check_policy_breaches",
    {
      title: "Check Treasury Policy Breaches",
      description:
        "Evaluates the 4 TreasuryGuard safety policies (Stablecoin Runway, Single-Asset Concentration, Liquidity Exit Risk, High-FDV Dilution Risk) for a Solana treasury and returns breaches with Evidence IDs.",
      inputSchema: {
        address: z
          .string()
          .min(32)
          .max(64)
          .describe("Solana wallet or Squads v4 multisig public key"),
        monthlyBurnUsd: z.number().positive().optional(),
        minRunwayMonths: z.number().positive().optional(),
        maxConcentrationPct: z.number().min(1).max(100).optional(),
        maxPoolImpactPct: z.number().min(0.1).max(100).optional(),
        minMcapFdvRatio: z.number().min(0.01).max(1).optional(),
      },
    },
    async ({
      address,
      monthlyBurnUsd,
      minRunwayMonths,
      maxConcentrationPct,
      maxPoolImpactPct,
      minMcapFdvRatio,
    }) => {
      const report = await runTreasuryAudit(address, {
        thresholds: {
          ...(monthlyBurnUsd ? { monthlyBurnUsd } : {}),
          ...(minRunwayMonths ? { minRunwayMonths } : {}),
          ...(maxConcentrationPct ? { maxConcentrationPct } : {}),
          ...(maxPoolImpactPct ? { maxPoolImpactPct } : {}),
          ...(minMcapFdvRatio ? { minMcapFdvRatio } : {}),
        },
      });

      const breaches = report.policies.filter(
        (p) => p.status === "WARN" || p.status === "CRITICAL"
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                address: report.address,
                resolvedVaultAddress: report.resolvedVaultAddress,
                overallHealth: report.overallHealth,
                breachCount: breaches.length,
                breaches,
                allPolicies: report.policies,
                evidenceLedger: report.evidenceLedger,
                attribution: COINGECKO_ATTRIBUTION,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerTool(
    "draft_safe_rebalance",
    {
      title: "Draft Safe Treasury Rebalance",
      description:
        "Cross-checks a proposed rebalance swap on Jupiter Quote API against live CoinGecko spot prices and top DEX pool reserve liquidity. Blocks if spread or pool impact exceeds safety thresholds; otherwise generates an unsigned Squads v4 proposal payload and Solana Blink URL.",
      inputSchema: {
        treasuryAddress: z
          .string()
          .min(32)
          .max(64)
          .describe("Solana treasury or Squads v4 multisig address"),
        inputMint: z
          .string()
          .default(WSOL_MINT)
          .describe("SPL token mint to sell (default WSOL)"),
        outputMint: z
          .string()
          .default(USDC_MINT)
          .describe("SPL token mint to buy (default USDC)"),
        amountUi: z
          .number()
          .positive()
          .describe("Human-readable input token amount to swap"),
        slippageBps: z.number().int().min(1).max(2000).optional(),
        maxPriceSpreadPct: z.number().min(0.1).max(50).optional(),
      },
    },
    async (args) => {
      const draft = await draftSafeRebalance(args);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(draft, null, 2),
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_rwa_benchmarks",
    {
      title: "Get RWA Treasury Benchmarks",
      description:
        "Fetches live tokenized T-bill and Real-World Asset (RWA) benchmarks from CoinGecko /rwas/markets (with keyless fallback) for idle DAO treasury diversification, complete with Evidence Provenance Ledger citations.",
      inputSchema: {},
    },
    async () => {
      const ledger = new EvidenceLedger();
      const benchmarks = await defaultCoinGeckoClient.getRwaBenchmarks(ledger);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                fetchedAt: new Date().toISOString(),
                attribution: COINGECKO_ATTRIBUTION,
                benchmarks,
                evidenceLedger: ledger.getAll(),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return server;
}
