// Module boundaries for the chat door (dependency-cruiser 18.7.2, doc/rules-reference.md). Elysia stays in the two
// HTTP shells; the domain imports no framework, database or network code; Postgres is only in the store and the
// composition root; the internal callers are only in upstream.ts and the root.
module.exports = {
  forbidden: [
    {
      name: "elysia-only-in-listeners",
      severity: "error",
      from: { path: "^(src|test)/", pathNot: "^src/(routes|count|main)(\\.test)?\\.ts$" },
      to: { dependencyTypes: ["npm", "npm-dev"], path: "(^|/)node_modules/elysia/" },
    },
    {
      name: "domain-inward-only",
      severity: "error",
      comment: "The domain knows its ports, never the store, the callers, the listeners or the root.",
      from: { path: "^src/domain/" },
      to: { path: "^src/(?!domain/)" },
    },
    {
      name: "domain-no-io",
      severity: "error",
      from: { path: "^src/domain/" },
      to: { dependencyTypes: ["core"], path: "^(node:)?(fs|net|tls|http|https|http2|dns|dgram|child_process)(/|$)" },
    },
    {
      name: "store-only-from-root",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/(main|rewrap|store)(\\.test)?\\.ts$" },
      to: { path: "^src/store\\.ts$" },
    },
    {
      name: "upstream-only-from-root",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/(main|upstream)(\\.test)?\\.ts$" },
      to: { path: "^src/upstream\\.ts$", dependencyTypesNot: ["type-only"] },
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
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
};
