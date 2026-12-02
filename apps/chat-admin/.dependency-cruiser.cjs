// Module boundaries for chat-admin (dependency-cruiser 18.7.2, doc/rules-reference.md). The MAS credential and every
// MAS call stay in src/mas.ts: only the composition root and the commands reach it, and no file opens a socket of its
// own (MAS is reached with fetch, kept to mas.ts by eslint's no-restricted-globals). Elysia stays in the HTTP shell.
module.exports = {
  forbidden: [
    {
      name: "elysia-only-in-server",
      severity: "error",
      from: { path: "^(src|scripts)/", pathNot: "^src/server(\\.test)?\\.ts$" },
      to: { dependencyTypes: ["npm", "npm-dev"], path: "(^|/)node_modules/elysia/" },
    },
    {
      name: "mas-only-through-commands",
      severity: "error",
      comment: "Only the commands and the composition root (and mas.ts's own test) reach the MAS adapter.",
      from: { path: "^(src|scripts)/", pathNot: "^src/(commands|main|mas\\.test|server\\.test|commands\\.test)\\.ts$" },
      to: { path: "^src/mas\\.ts$", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "no-raw-sockets",
      severity: "error",
      comment: "chat-admin talks only to MAS, through fetch in src/mas.ts.",
      from: {},
      to: { dependencyTypes: ["core"], path: "^(node:)?(dns|dns/promises|http|https|http2|net|tls|dgram)$" },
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
    // Imports these rules must refuse; scripts/boundaries.test.ts cruises them on their own.
    exclude: { path: "^scripts/boundary-fixtures/" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
};
