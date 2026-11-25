import path from "node:path";
import js from "@eslint/js";
import { defineConfig, includeIgnoreFile } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";

const gitignorePath = path.resolve(import.meta.dirname, ".gitignore");
// From `sv add eslint` (sv 1.7.1), moved to the root so one config covers every app and package. Its Svelte
// parts (eslint-plugin-svelte) come back with apps/web.

export default defineConfig(
  includeIgnoreFile(gitignorePath),
  js.configs.recommended,
  ts.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
      // see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
      "no-undef": "off",
    },
  },
  {
    ignores: [
      ".claude/**",
      "**/drizzle/**",
      "**/*.config.*",
      "**/.dependency-cruiser.cjs",
      // apps/server, apps/web and packages/rendering still lint and format with their own Biome (each one's `check`),
      // and packages/brand with its own checks, until the tooling swap moves them here (agent-kit
      // notes/monorepo/proposal.md, migration step 7).
      "apps/server/**",
      "apps/web/**",
      "packages/brand/**",
      "packages/rendering/**",
      // Written by @atproto/lex-builder and tsc, and compared byte for byte by packages/lexicons/scripts/generate.ts.
      "packages/lexicons/src/generated/**",
      "packages/lexicons/types/**",
    ],
  },
);
