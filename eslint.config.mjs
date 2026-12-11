import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "next-env.d.ts",
    "src/generated/**",
  ]),
  {
    // PM2 reads this file with plain Node (CommonJS), so `require` is the right tool here.
    files: ["ecosystem.config.js"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // `const { code: _locked, ...data } = input` is how a field is deliberately left out.
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { varsIgnorePattern: "^_", argsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
]);
