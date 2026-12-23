import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  transpilePackages: ["@cloudvault/shared"],
  experimental: { useTypeScriptCli: false, webpackBuildWorker: false },
};

export default config;
