import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["**/.next/", "**/coverage/", "**/dist/", "**/out/", "**/next-env.d.ts"]),
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    rules: {
      "no-debugger": "error",
      "no-duplicate-imports": "error",
      "no-unreachable": "error",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.strict],
  },
);
