import { AuditThresholds } from "./types";

export const COINGECKO_ATTRIBUTION = {
  text: "Market & Onchain Data Powered by CoinGecko API",
  url: "https://www.coingecko.com/en/api",
} as const;

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
export const USDS_MINT = "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA";

export const KNOWN_STABLECOIN_MINTS = new Set<string>([
  USDC_MINT,
  USDT_MINT,
  PYUSD_MINT,
  USDS_MINT,
  "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD", // JupUSD
  "USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX",
  "UXPhBoR3qG4UCiGNJfV7MqhHyFqKN68g45GoYvAeL2M",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
]);

export const KNOWN_TOKEN_METADATA: Record<
  string,
  { symbol: string; name: string; coingeckoId?: string }
> = {
  [WSOL_MINT]: { symbol: "SOL", name: "Solana", coingeckoId: "solana" },
  [USDC_MINT]: { symbol: "USDC", name: "USD Coin", coingeckoId: "usd-coin" },
  [USDT_MINT]: { symbol: "USDT", name: "Tether", coingeckoId: "tether" },
  [PYUSD_MINT]: { symbol: "PYUSD", name: "PayPal USD", coingeckoId: "paypal-usd" },
  [USDS_MINT]: { symbol: "USDS", name: "USDS", coingeckoId: "usds" },
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: {
    symbol: "JupUSD",
    name: "Jupiter USD",
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    symbol: "JUP",
    name: "Jupiter",
    coingeckoId: "jupiter-exchange-solana",
  },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: {
    symbol: "JTO",
    name: "Jito",
    coingeckoId: "jito-governance-token",
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    symbol: "JitoSOL",
    name: "Jito Staked SOL",
    coingeckoId: "jito-staked-sol",
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    symbol: "mSOL",
    name: "Marinade Staked SOL",
    coingeckoId: "msol",
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    symbol: "BONK",
    name: "Bonk",
    coingeckoId: "bonk",
  },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: {
    symbol: "PYTH",
    name: "Pyth Network",
    coingeckoId: "pyth-network",
  },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": {
    symbol: "RAY",
    name: "Raydium",
    coingeckoId: "raydium",
  },
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: {
    symbol: "RENDER",
    name: "Render",
    coingeckoId: "render-token",
  },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: {
    symbol: "ORCA",
    name: "Orca",
    coingeckoId: "orca",
  },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: {
    symbol: "WIF",
    name: "dogwifhat",
    coingeckoId: "dogwifcoin",
  },
};

export const DEFAULT_AUDIT_THRESHOLDS: AuditThresholds = {
  monthlyBurnUsd: 50000,
  minRunwayMonths: 6,
  maxConcentrationPct: 35,
  maxPoolImpactPct: 10,
  minMcapFdvRatio: 0.45,
};

export interface TreasuryPreset {
  id: string;
  label: string;
  subtitle: string;
  address: string;
  badge: string;
}

// Well-known public Solana Foundation / ecosystem / DAO treasury & vault addresses
export const TREASURY_PRESETS: TreasuryPreset[] = [
  {
    id: "solana-foundation",
    label: "Solana Foundation Treasury",
    subtitle: "Public ecosystem multi-asset reserve wallet",
    address: "7VHUFJHWu2CuExkJcJrzhQPJ2oygupTWkL2A2For4BmE",
    badge: "Foundation",
  },
  {
    id: "ecosystem-vault",
    label: "Solana Ecosystem Vault",
    subtitle: "High-balance public SOL & SPL treasury",
    address: "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ",
    badge: "Ecosystem",
  },
  {
    id: "squads-v4-multisig",
    label: "Squads v4 Multisig Treasury",
    subtitle: "Verified Mainnet 3/5 Squads v4 PDA & Vault",
    address: "2sDCnerxEhvvbF1ng8kToXkS6Ng3fw34DZ7ecUifXjyj",
    badge: "Squads v4",
  },
];
