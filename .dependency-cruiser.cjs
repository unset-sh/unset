// Which folder may import what (dependency-cruiser 18.7.2, doc/rules-reference.md). Bun's isolated install already
// refuses an import of a package the workspace does not list; these rules say so in the check and cover what stays
// inside one workspace. Each vendor SDK is imported from one folder only, so replacing it touches that folder.
// Each app keeps its own rules in apps/<app>/.dependency-cruiser.cjs, run by its own check and
// proved by its scripts/boundaries.test.ts; this file covers packages/, scripts/ and the Synapse policy tests.
const sharedRules = require("./.dependency-cruiser.shared.cjs");

const only = (name, pkg, home) => ({
  name,
  severity: "error",
  from: { pathNot: home },
  to: { path: `node_modules/${pkg}/` },
});

module.exports = {
  forbidden: [
    ...sharedRules({
      unresolvable: [
        { path: "^\\$app/", reason: "SvelteKit's virtual modules, resolved by Vite only." },
        { path: "^\\./\\$types$", reason: "SvelteKit generates ./$types beside each route at sync." },
      ],
      crossApp: [
        {
          path: "^scripts/(env-tables|staging-connection-budget\\.test)\\.ts$",
          reason: "Reads each app's config declarations to write and check docs/env and the connection budget.",
        },
        {
          path: "^apps/chat-server-policy/test/server-ops\\.test\\.ts$",
          reason: "Drives a real Synapse through the API's chat adapter; the policy folder has no package.json.",
        },
      ],
      packagePaths: [
        {
          path: "^scripts/(env-tables(\\.test)?|staging-connection-budget\\.test)\\.ts$",
          reason: "The root lists no @unset-sh/server-kit dependency yet.",
        },
        {
          path: "^apps/chat-server-policy/test/(ticket|ticket-login\\.test|media-delete\\.test)\\.ts$",
          reason: "Signs tickets as the API does; the policy folder has no package.json to list chat-envelope.",
        },
      ],
    }),
    only("openfga-only-in-its-adapter", "@openfga/[^/]+", "^packages/authz/src/openfga/"),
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
      path: "(\\.svelte-kit|/build/|/dist/|^\\.claude/|^packages/brand/site/|^packages/lexicons/types/|^scripts/boundary-fixtures/)",
    },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
  },
};
