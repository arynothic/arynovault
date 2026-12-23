import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ["@cloudvault/shared"],
  experimental: { useTypeScriptCli: false, webpackBuildWorker: false },
};

export default config;
