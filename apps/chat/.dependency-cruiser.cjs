// Module boundaries for the chat page (dependency-cruiser 18.7.2, doc/rules-reference.md). matrix-js-sdk is imported
// only in src/matrix/, so no SDK type reaches a screen; src/domain/ is framework-free: no SDK,
// no Svelte, no adapter. scripts/boundaries.test.ts cruises a fixture that breaks each rule.
const sharedRules = require("../../.dependency-cruiser.shared.cjs");

module.exports = {
  forbidden: [
    ...sharedRules({
      crossApp: [
        {
          path: "^test/[^/]+\\.test\\.ts$",
          reason:
            "The Synapse end-to-end suite starts the door, the API's chat adapter and the policy's ticket signer.",
        },
        {
          path: "^src/domain/passkey-unlock\\.test\\.ts$",
          reason: "Checks the page's challenge against the door's own; chat-door exports nothing yet.",
        },
      ],
    }),
    {
      name: "matrix-sdk-only-in-matrix",
      severity: "error",
      from: { path: "^(src|scripts)/", pathNot: "^src/matrix/" },
      to: { dependencyTypes: ["npm", "npm-dev"], path: "(^|/)node_modules/matrix-js-sdk/" },
    },
    {
      name: "domain-framework-free",
      severity: "error",
      comment: "domain/ holds the page's own words and rules; it imports only domain/.",
      from: { path: "^src/domain/", pathNot: "\\.test\\.ts$" },
      to: { pathNot: "^src/domain/" },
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
