import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.resolve(__dirname),
  serverExternalPackages: ["@sqds/multisig", "@solana/web3.js", "@solana/spl-token"],
};

export default nextConfig;
