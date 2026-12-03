// Module boundaries for the chat page (dependency-cruiser 18.7.2, doc/rules-reference.md). matrix-js-sdk is imported
// only in src/matrix/, so no SDK type reaches a screen (old ADR 0099 decision 3); src/core/ is framework-free: no SDK,
// no Svelte, no adapter. scripts/boundaries.test.ts cruises a fixture that breaks each rule.
module.exports = {
  forbidden: [
    {
      name: "matrix-sdk-only-in-matrix",
      severity: "error",
      from: { path: "^(src|scripts)/", pathNot: "^src/matrix/" },
      to: { dependencyTypes: ["npm", "npm-dev"], path: "(^|/)node_modules/matrix-js-sdk/" },
    },
    {
      name: "core-framework-free",
      severity: "error",
      comment: "core/ holds the page's own words and rules; it imports only core/.",
      from: { path: "^src/core/", pathNot: "\\.test\\.ts$" },
      to: { pathNot: "^src/core/" },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    // dependency-cruiser 18.7.2 reads TypeScript only through typescript <7, so it parses with swc instead.
    parser: "swc",
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^scripts/boundary-fixtures/" },
    // Vite's conditions for the page; "svelte" resolves @unset-sh/ui's packaged components.
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "browser", "svelte", "default"] },
  },
};
