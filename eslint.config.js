import path from "node:path";
import js from "@eslint/js";
import { defineConfig, includeIgnoreFile } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";

// svelte-eslint-parser 1.10's opt-in hook gives typed rules the props of an imported .svelte component, which they
// otherwise read as any (its README, "Experimental"). It installs when the parser loads, so the flag is set first.
process.env.SVELTE_ESLINT_PARSER_EXPERIMENTAL_TS_SYS_HOOK = "1";
const { default: svelte } = await import("eslint-plugin-svelte");

const gitignorePath = path.resolve(import.meta.dirname, ".gitignore");
// From `sv add eslint` (sv 1.7.1) and eslint-plugin-svelte 3.24.1's README ("TypeScript project"), at the root so one
// config covers every app and package. Web is on SvelteKit 3, which has no svelte.config.js to pass as `svelteConfig`.

// The rules the apps' Biome configs turned on beyond its recommended set, kept so the swap weakens nothing.
const tests = ["describe", "it", "test"];
const focusedOrSkipped = tests.flatMap((name) =>
  ["only", "skip", "todo"].map((modifier) => ({
    selector: `CallExpression > MemberExpression.callee[object.name="${name}"][property.name="${modifier}"]`,
    message: `${name}.${modifier} leaves tests out of the run.`,
  })),
);
const hexColour = {
  selector: "Literal[value=/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]",
  message: "Colours come from @unset-sh/brand, never a hex value in the source.",
};

export default defineConfig(
  includeIgnoreFile(gitignorePath),
  js.configs.recommended,
  ts.configs.recommendedTypeChecked,
  svelte.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname, extraFileExtensions: [".svelte"] },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
      // see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
      "no-undef": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "no-console": "error",
      "@typescript-eslint/prefer-promise-reject-errors": ["error", { allowThrowingUnknown: true }],
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", name: ["describe", "it", "suite", "test"], package: "node:test" },
          ],
        },
      ],
      // Biome's noUnusedVariables skips names that start with an underscore; so does this.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      // Spoofing and whitespace tests spell those characters out on purpose, in patterns and test strings.
      "no-irregular-whitespace": ["error", { skipRegExps: true, skipTemplates: true }],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-param-reassign": "error",
      "prefer-const": "error",
      "no-restricted-syntax": ["error", ...focusedOrSkipped],
    },
  },
  {
    files: ["**/*.test.ts", "**/test/**/*.ts", "**/e2e/**/*.ts"],
    rules: { "@typescript-eslint/require-await": "off", "@typescript-eslint/await-thenable": "off" },
  },
  {
    files: ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],
    languageOptions: { parserOptions: { projectService: true, parser: ts.parser } },
    // Svelte 5 declares props with `let { data } = $props()`; Biome's Svelte override turned useConst off too.
    rules: { "prefer-const": "off" },
  },
  {
    // Moved in with Biome, which has no type-aware rules. typescript-eslint's type-checked rules find 384 issues
    // here (2026-11-25), mostly require-await and no-floating-promises in tests; each folder turns them on in its
    // own pull request with its fixes. Everything Biome enforced is enforced above.
    files: ["apps/web/**"],
    ignores: ["apps/web/src/lib/**"],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    // dependency-cruiser fixtures: imports a rule must refuse, outside every TypeScript project on purpose.
    files: [
      "apps/api/scripts/boundary-fixtures/**",
      "apps/chat/scripts/boundary-fixtures/**",
      "scripts/boundary-fixtures/**",
    ],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    // Test plugins: plain JavaScript the plugin runner runs in its own tests and the API's runner integration test, some
    // hostile on purpose, outside every TypeScript project.
    files: ["apps/plugin-runner/src/fixtures/**", "apps/api/src/adapters/plugin-runner/plugin-fixtures/**"],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    // The plugin runner's workerd modules: plain JavaScript read as text by src/workerd.ts and run inside workerd, whose
    // `cloudflare:workers` types are not installed, outside every TypeScript project.
    files: ["apps/plugin-runner/src/workerd/*.js"],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    // Isolated Node developer tools are plain JavaScript outside the application TypeScript projects.
    files: [".agents/tools/**/*.mjs"],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    // The Jev spike installs its own SDK in .agents/jev, outside the workspace install CI runs, so type information
    // for that import does not exist there. `tsc -p .agents/jev` checks these files; the scoring files stay type-checked.
    files: [
      ".agents/jev/eval/run.ts",
      ".agents/jev/eval/run-checks.ts",
      ".agents/jev/eval/run-full.ts",
      ".agents/jev/eval/client.ts",
      ".agents/jev/questions/full.ts",
      ".agents/jev/router/route.ts",
    ],
    extends: [ts.configs.disableTypeChecked],
  },
  {
    files: ["apps/web/**", "packages/rendering/**"],
    rules: { "no-restricted-syntax": ["error", ...focusedOrSkipped, hexColour] },
  },
  {
    // The door calls Synapse and the API only from src/upstream.ts.
    files: ["apps/chat-door/**"],
    ignores: ["apps/chat-door/src/upstream.ts", "apps/chat-door/**/*.test.ts"],
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: "Call Synapse and the API from src/upstream.ts." }],
    },
  },
  {
    // A route's load, actions and handlers take the types SvelteKit generates for that route (./$types: params, parent
    // data and the page's props follow the route), not the generic ones (kit 3.2.0 src/core/sync/write_types).
    files: ["apps/web/src/routes/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@sveltejs/kit",
              importNames: ["Load", "ServerLoad", "Actions", "Action", "RequestHandler"],
              message: "Import this route's own type from ./$types.",
            },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      ".claude/**",
      // Pinned upstream agent knowledge and discovery links, not application source.
      ".codex/agents/**",
      ".agents/vendor/**",
      ".agents/skills/**",
      ".cursor/skills/**",
      ".agents/specialists/**",
      ".agents/plays/**",
      ".agents/templates/**",
      ".agents/data/**",
      "**/*.config.*",
      "**/.dependency-cruiser*.cjs",
      // rendering's build output, named in its own .gitignore, which the root's includeIgnoreFile does not read.
      "packages/rendering/dist/**",
      "packages/rendering/packed/**",
      "packages/rendering/gallery/out/**",
      // packages/ui's svelte-package output and svelte-check's, named in its own .gitignore.
      "packages/ui/dist/**",
      "packages/ui/.svelte-check/**",
      // Brand keeps its own checks and generated files (bunfig.toml's [fmt] says the same).
      "packages/brand/**",
      // Generated: written by `bun run app-types` and ignored by git.
      "apps/api/internal/**",
      // Better Auth's Drizzle schema, written by `auth generate` and checked by `auth check schema`.
      "apps/api/src/adapters/auth/schema.ts",
      "packages/lexicons/src/generated/**",
      "packages/lexicons/types/**",
      // shadcn-svelte files copied from brand, pinned by hash in packages/ui/src/lib/components/ui/source.json.
      "packages/ui/src/lib/components/ui/**/*.svelte",
      "packages/ui/src/lib/components/ui/**/index.ts",
      "packages/ui/src/lib/components/icon-placeholder/**",
      "packages/ui/src/lib/components/native-popover/native-popover.svelte",
      "packages/ui/src/lib/components/native-checkbox/native-checkbox.svelte",
      "packages/ui/src/lib/components/native-radio-group/native-radio-group*.svelte",
      "packages/ui/src/lib/components/native-radio-group/context.ts",
      "packages/ui/src/lib/utils.ts",
      // The chat page's build and svelte-check's output, named in apps/chat/.gitignore.
      "apps/chat/dist/**",
      "apps/chat/.svelte-check/**",
    ],
  },
);
