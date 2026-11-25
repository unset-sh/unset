// Module boundaries for web (CLAUDE.md "Rules"; agent-kit rules/principles.md "Design"), dependency-cruiser 18.7.2
// (doc/rules-reference.md). Browser code never reaches the server: only the backend client under
// src/lib/server/backend/ holds Eden, the server's App type and the Elysia copy that type resolves against. SvelteKit
// itself refuses a `$lib/server` import from browser code at build time (`bun run build` is part of check); these rules
// keep each vendor SDK in one home (Alex, 2026-11-24, "keep it easy to replace"), so browser code cannot reach Eden or
// the server's types either.

/** Each package and the one folder allowed to import it. A new SDK is a new row, in the same PR. */
const SDK_HOMES = [
  // Eden and the server's published App type, which names Elysia's own types (org-0017, unset#12).
  { sdk: "@elysia/[^/]+", home: "^src/lib/server/backend/" },
  { sdk: "elysia", home: "^src/lib/server/backend/" },
  { sdk: "@unset-sh/server", home: "^src/lib/server/backend/" },
];

module.exports = {
  forbidden: [
    // Bun's isolated install resolves a package to the workspace root's node_modules/.bun/<name>@<version>/node_modules/
    // <name>/, so each rule matches the package's own folder wherever it sits. A workspace link (@unset-sh/server)
    // resolves to the app's folder, matched by the second path.
    ...SDK_HOMES.map(({ sdk, home }) => ({
      name: `sdk-home:${sdk}`,
      severity: "error",
      comment: `${sdk} is imported only from ${home}.`,
      from: { path: "^(src|scripts)/", pathNot: home },
      to: {
        path:
          sdk === "@unset-sh/server"
            ? "(^|/)node_modules/@unset-sh/server/|(^|/)\\.\\./server/"
            : `(^|/)node_modules/${sdk}/`,
      },
    })),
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
