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
  { sdk: "@milkdown/[^/]+", home: "^src/lib/components/ui/markdown-editor/" },
  // CodeMirror, only to configure the code blocks Crepe draws.
  { sdk: "@codemirror/[^/]+", home: "^src/lib/components/ui/markdown-editor/" },
  // Floating UI only as Crepe's slash menu middleware.
  { sdk: "@floating-ui/dom", home: "^src/lib/components/ui/markdown-editor/" },
  // The sanitiser behind the editor's Trusted Types default policy.
  { sdk: "dompurify", home: "^src/lib/components/ui/markdown-editor/" },
  // Reading a stored page. The editor does not import it.
  { sdk: "svelte-streamdown", home: "^src/lib/components/ui/markdown-body/" },
  // The code block's syntax highlighter. Replacing it replaces this folder.
  { sdk: "shiki", home: "^src/lib/highlight/" },
  // The headless components under the shadcn-svelte copies, and the command palette, which also reuses its scoring.
  { sdk: "bits-ui", home: "^src/lib/(components/ui/|components/shell/search-dialog\\.svelte$|shell/commands\\.ts$)" },
  // The shadcn-svelte copies' variant helper.
  { sdk: "tailwind-variants", home: "^src/lib/components/ui/" },
  // The class-name joiner, behind `cn()` in utils.ts.
  { sdk: "cn", home: "^src/lib/utils\\.ts$" },
];

/**
 * Bun's own modules (`import … from "bun"`) exist under `bun server.ts` only, never in
 * Vite's build or dev server: only the Valkey client uses them, and only server.ts imports it (note.ts).
 */
const BUN_HOME = "^src/lib/server/valkey/";

module.exports = {
  forbidden: [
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
    // Imports these rules must refuse; scripts/boundaries.test.ts cruises them on their own.
    exclude: { path: "(\\.svelte-kit|/build/|^build/|^scripts/boundary-fixtures/)" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
  },
};
