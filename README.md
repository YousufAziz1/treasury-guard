# TreasuryGuard

**Autonomous, Zero-Hallucination Solana DAO & Squads v4 Multisig Treasury AI Agent**

> Built from scratch from Dec 2026 for the Superteam x CoinGecko Long Tail: AI Agents Hackathon

TreasuryGuard continuously monitors any public Solana wallet or **Squads v4** multisig vault on-chain, evaluates 4 institutional treasury safety policies against live **CoinGecko API** market, DEX liquidity, holder security, Megafilter FDV, and RWA benchmark data, records every metric in a source-traceable **Evidence Provenance Ledger** (`[E1]`, `[E2]`, ...), and drafts slippage- & spread-checked unsigned rebalance proposals (**Squads v4** + **Jupiter** + **Solana Blinks**) without ever holding private keys.

---

## 3-Command Quick Start (For Judges)

```bash
cp .env.example .env
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).
*Note: `COINGECKO_PRO_API_KEY` is optional—TreasuryGuard automatically uses `https://pro-api.coingecko.com/api/v3` when a Pro/Analyst key is provided and gracefully falls back to keyless public CoinGecko / GeckoTerminal endpoints when empty.*

---

## Architecture Overview

```text
+-------------------------------------------------------------------+
|  Next.js 15 Institutional Web3 Dashboard  (src/app/page.tsx)      |
|  - 3 Public Solana Presets + Custom Address / Squads v4 Input     |
|  - 4 Policy Health Cards (PASS / WARN / CRITICAL)                 |
|  - Safe Rebalance Panel (Squads v4 / Jupiter / Solana Blinks)     |
|  - Autonomous 24/7 SSE Monitor (/api/monitor/stream)              |
|  - Expandable Evidence Provenance Ledger ([E1], [E2], ...)        |
+-------------------------------+-----------------------------------+
                                |
          +---------------------+---------------------+
          |                                           |
+---------v----------+                      +---------v----------+
| Next.js API Routes |                      |  MCP Server        |
| /api/audit         |                      |  src/mcp/server.ts |
| /api/rebalance/draft                      |  stdio & /mcp HTTP |
| /api/actions/rebalance (Blink v2.1.3)     |  4 Agent Tools     |
| /api/monitor/stream (SSE)                 +--------------------+
| /api/rwa           |
+---------+----------+
          |
+---------v---------------------------------------------------------+
| Core Engines:                                                     |
| - src/lib/coingecko.ts     (TTL Cache, Dedup, 429 Backoff)        |
| - src/lib/solana.ts        (Squads v4, SPL/Token-2022, Jupiter)   |
| - src/lib/policy-engine.ts (4 Deterministic Risk Policies)        |
| - src/lib/evidence.ts      (Zero-Hallucination Evidence Ledger)   |
+-------------------------------------------------------------------+
```

---

## How CoinGecko API is Used

TreasuryGuard's `CoinGeckoClient` (`src/lib/coingecko.ts`) implements **in-memory TTL caching**, **concurrent request deduplication**, and **exponential backoff on HTTP 429** (honoring `Retry-After`). It supports `COINGECKO_PRO_API_KEY` via `https://pro-api.coingecko.com/api/v3` (`x-cg-pro-api-key`) with automatic keyless/demo fallback.

Every single endpoint response is logged into the **Evidence Provenance Ledger** (`src/lib/evidence.ts`) with `{ id, source: "CoinGecko API", endpoint, fetchedAt, value }`:

1. **`GET /simple/token_price/solana` & `GET /onchain/simple/networks/solana/token_price/{mint}`**
   - Fetches real-time USD pricing with `precision=full` for both blue-chip and long-tail SPL / Token-2022 assets held in a treasury.
2. **`GET /onchain/networks/solana/tokens/{mint}/pools`**
   - Retrieves top Solana DEX pool reserve liquidity (`reserve_in_usd`) to compute safe max rebalance clip sizes (capped at `10%` of top pool depth) and trigger the **Liquidity Exit Risk Policy**.
3. **`GET /onchain/networks/solana/tokens/{mint}/info` & `GET /onchain/networks/solana/tokens/{mint}/top_holders`**
   - Inspects token GT security score and top-10 holder concentration percentage.
4. **`GET /coins/megafilter`** *(Dec 1, 2026 CoinGecko endpoint)*
   - Filters Solana ecosystem tokens (`networks=solana`) to compute `market_cap / fully_diluted_valuation` ratios and flag low-float / high-FDV unlock dilution risk.
5. **`GET /rwas/markets`**
   - Fetches tokenized Treasury Bill and Real-World Asset (RWA) benchmarks for idle stablecoin diversification recommendations.

---

## How Solana is Used

TreasuryGuard interacts directly with Solana Mainnet without ever holding or requesting private keys:

- **Squads v4 Multisig Inspection & Proposal Drafting (`@sqds/multisig`)**:
  - `inspectSquadsOrWallet` checks if an address is a Squads v4 Multisig PDA (`accounts.Multisig.fromAccountAddress`), resolves its `Vault 0` PDA (`getVaultPda`), and reads threshold/member count.
  - When drafting rebalances, `buildUnsignedSquadsAndTxPayload` constructs unsigned `instructions.vaultTransactionCreate` payloads wrapping Jupiter swap instructions for multisig signer review.
- **Solana Mainnet RPC (`@solana/web3.js` & `@solana/spl-token`)**:
  - Reads live native SOL (`getBalance`) plus both **SPL Token** (`TOKEN_PROGRAM_ID`) and **Token-2022** (`TOKEN_2022_PROGRAM_ID`) accounts via `getParsedTokenAccountsByOwner`.
- **Jupiter Quote & Swap Instructions Cross-Check**:
  - Compares live Jupiter Quote output (`lite-api.jup.ag/swap/v1/quote`) against CoinGecko spot reference prices and **blocks** execution if spread exceeds the configured threshold (default `2.5%`) or exceeds `10%` of top DEX pool depth.
- **Solana Actions / Blinks (`public/actions.json` & `/api/actions/rebalance`)**:
  - Implements Solana Actions v2.1.3 with `X-Action-Version: 2.1.3`, `X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, CORS headers, and unsigned transaction construction (`POST`).
- **Optional Wallet Connect**:
  - Supports Phantom / Solflare browser extension connection (`window.solana` / `window.solflare`) to audit the connected wallet or preview-sign drafted transactions locally.

---

## MCP Server (Agentic Interoperability)

TreasuryGuard exposes an official Model Context Protocol (MCP) server supporting both **stdio** and **Streamable HTTP** (`/mcp`):

- **Next.js Streamable HTTP endpoint**: `POST http://localhost:3000/mcp`
- **Standalone stdio**: `npm run mcp:stdio`
- **Standalone HTTP**: `npx tsx src/mcp/server.ts --http --port 3001`

Exposed MCP tools:
1. `audit_solana_treasury`
2. `check_policy_breaches`
3. `draft_safe_rebalance`
4. `get_rwa_benchmarks`

---

## Testing & Verification

```bash
npm test       # Runs Vitest unit & schema test suite
npm run lint   # Runs Next.js ESLint checks
npm run build  # Runs TypeScript & Next.js 15 production build
```

---

## Screenshots

Live captures from the deployed app (CoinGecko Pro data, verified Mainnet Squads v4 multisig preset):

### Dashboard, KPI strip & 4 policy health cards
![TreasuryGuard dashboard](docs/screenshots/01-dashboard-overview.svg)

### Safe rebalance: Jupiter/CoinGecko spread check, Blink & unsigned Squads v4 transaction
![Safe rebalance panel](docs/screenshots/02-rebalance-blink-squads.svg)

### Evidence Provenance Ledger & SSE monitor
![Evidence Provenance Ledger](docs/screenshots/03-evidence-provenance-ledger.svg)

---

## CoinGecko Attribution

**Market & Onchain Data Powered by CoinGecko API** — [https://www.coingecko.com/en/api](https://www.coingecko.com/en/api)

This attribution is displayed visibly in the TreasuryGuard dashboard header and footer, every audit JSON payload, Solana Blink Action metadata, and every MCP tool response.
