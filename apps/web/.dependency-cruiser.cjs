// Module boundaries for web (CLAUDE.md "Rules"), dependency-cruiser 18.7.2
// (doc/rules-reference.md). Browser code never reaches the server: only the backend client under
// src/lib/server/backend/ holds Eden, the server's App type and the Elysia copy that type resolves against. SvelteKit
// itself refuses a `$lib/server` import from browser code at build time (`bun run build` is part of check); these rules
// keep each vendor SDK in one home ("keep it easy to replace"), so browser code cannot reach Eden or
// the server's types either.

/** Each package and the one folder allowed to import it. A new SDK is a new row, in the same PR. */
const SDK_HOMES = [
  // Eden and the server's published App type, which names Elysia's own types (unset#12).
  { sdk: "@elysia/[^/]+", home: "^src/lib/server/backend/" },
  { sdk: "elysia", home: "^src/lib/server/backend/" },
  { sdk: "@unset-sh/api", home: "^src/lib/server/backend/" },
  // Crepe and the rest of Milkdown. Replacing the editor replaces this folder.
  { sdk: "@milkdown/[^/]+", home: "^src/lib/components/markdown-editor/" },
  // CodeMirror, only to configure the code blocks Crepe draws.
  { sdk: "@codemirror/[^/]+", home: "^src/lib/components/markdown-editor/" },
  // Floating UI only as Crepe's slash menu middleware.
  { sdk: "@floating-ui/dom", home: "^src/lib/components/markdown-editor/" },
  // The sanitiser behind the editor's Trusted Types default policy.
  { sdk: "dompurify", home: "^src/lib/components/markdown-editor/" },
  // Reading a stored page. The editor does not import it.
  { sdk: "svelte-streamdown", home: "^src/lib/components/markdown-body/" },
  // The code block's syntax highlighter. Replacing it replaces this folder.
  { sdk: "shiki", home: "^src/lib/highlight/" },
  // The command palette, which reuses the scoring of the headless components under @unset-sh/ui's shadcn-svelte copies.
  { sdk: "bits-ui", home: "^src/lib/(components/shell/search-palette\\.svelte$|shell/commands\\.ts$)" },
];

/**
 * Bun's own modules (`import … from "bun"`) exist under `bun server.ts` only, never in
 * Vite's build or dev server: only the Valkey client uses them, and only server.ts imports it (note.ts).
 */
const BUN_HOME = "^src/lib/server/valkey/";

const sharedRules = require("../../.dependency-cruiser.shared.cjs");

module.exports = {
  forbidden: [
    ...sharedRules({
      unresolvable: [
        { path: "^\\$app/", reason: "SvelteKit's virtual modules, resolved by Vite only." },
        { path: "^\\./\\$types$", reason: "SvelteKit generates ./$types beside each route at sync." },
      ],
    }),
    // Bun's isolated install resolves a package to the workspace root's node_modules/.bun/<name>@<version>/node_modules/
    // <name>/, so each rule matches the package's own folder wherever it sits. A workspace link (@unset-sh/api)
    // resolves to the app's folder, matched by the second path.
    ...SDK_HOMES.map(({ sdk, home }) => ({
      name: `sdk-home:${sdk}`,
      severity: "error",
      comment: `${sdk} is imported only from ${home}.`,
      from: { path: "^(src|scripts)/", pathNot: home },
      to: {
        path:
          sdk === "@unset-sh/api" ? "(^|/)node_modules/@unset-sh/api/|(^|/)\\.\\./api/" : `(^|/)node_modules/${sdk}/`,
      },
    })),
    {
      name: "api-type-only",
      severity: "error",
      comment: "Web takes only the API's published App type for Eden; no API code runs in web (decision 0002).",
      from: { path: "^(src|scripts)/" },
      to: {
        path: "(^|/)node_modules/@unset-sh/api/|(^|/)\\.\\./api/",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "bun-home",
      severity: "error",
      comment: `Bun's own modules are imported only from ${BUN_HOME}.`,
      from: { path: "^(src|scripts)/", pathNot: BUN_HOME },
      // Resolved through @types/bun with the tsconfig, and as Bun's core module without it.
      to: { path: "^bun$|(^|/)node_modules/@types/bun/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    // Imports these rules must refuse (scripts/boundaries.test.ts cruises them on their own), and the lexicons'
    // generated declarations, whose `.ts` specifiers dependency-cruiser cannot resolve.
    exclude: { path: "(\\.svelte-kit|/build/|^build/|^scripts/boundary-fixtures/|/packages/lexicons/types/)" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
  },
};
