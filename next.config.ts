import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  ...(process.env.VERCEL
    ? {}
    : { outputFileTracingRoot: path.resolve(__dirname) }),
  serverExternalPackages: [
    "@solana/spl-token",
    "bigint-buffer",
    "bufferutil",
    "utf-8-validate",
    "rpc-websockets",
    "@modelcontextprotocol/sdk",
  ],
};

export default nextConfig;
