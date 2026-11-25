// Which folder may import what (dependency-cruiser 18.7.2, doc/rules-reference.md). Bun's isolated install already
// refuses an import of a package the workspace does not list; these rules say so in the check and cover what stays
// inside one workspace. Each vendor SDK is imported from one folder only, so replacing it touches that folder
// (Alex, 2026-11-24). Each app keeps its own rules in apps/<app>/.dependency-cruiser.cjs, run by its own check and
// proved by its scripts/boundaries.test.ts; this file covers packages/.
const only = (name, pkg, home) => ({
  name,
  severity: "error",
  from: { pathNot: home },
  to: { path: `node_modules/${pkg}/` },
});

module.exports = {
  forbidden: [
    {
      name: "no-unresolvable",
      comment: "A workspace sees only what its package.json lists; an import of anything else fails at run time.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, pathNot: "^(\\$app/|\\./\\$types$)" },
    },
    only("openfga-only-in-its-adapter", "@openfga/[^/]+", "^packages/access/src/openfga/"),
    only("lex-only-in-lexicons", "@atproto/lex-[^/]+", "^packages/lexicons/"),
    {
      name: "packages-know-no-http-framework",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "node_modules/elysia/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    // Build output, generated files, the kit copy, and brand's private gallery site, which resolves Vite aliases
    // ($lib, $brand-*) of its own and ships in no package (packages/brand package.json "files"). packages/lexicons/types
    // holds generated declarations whose `.ts` specifiers dependency-cruiser cannot resolve.
    exclude: {
      path: "(\\.svelte-kit|/build/|/dist/|/drizzle/|^\\.claude/|^packages/brand/site/|^packages/lexicons/types/)",
    },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
  },
};
