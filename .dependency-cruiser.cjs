// Which folder may import what (dependency-cruiser 18.7.2, doc/rules-reference.md). Bun's isolated install already
// refuses an import of a package the workspace does not list; these rules say so in the check and cover what stays
// inside one workspace. Each vendor SDK is imported from one folder only, so replacing it touches that folder.
// Each app keeps its own rules in apps/<app>/.dependency-cruiser.cjs, run by its own check and
// proved by its scripts/boundaries.test.ts; this file covers packages/, scripts/, deploy/ and the Synapse policy tests.
const sharedRules = require("./.dependency-cruiser.shared.cjs");

const PACKAGE_EDGES = [
  {
    from: "seal",
    to: "server-kit",
    reason: "A keyring is read as a server-kit config field (type only outside tests).",
  },
  {
    from: "db",
    to: "server-kit",
    reason: "The migration command reads its configuration and logs through server-kit.",
  },
  { from: "authz", to: "plugin-contract", reason: "Plugin grants are OpenFGA relations; the contract names them." },
  { from: "plugin-sdk", to: "plugin-contract", reason: "The SDK hands a plugin the operations the contract lists." },
  { from: "plugin-contract", to: "lexicons", reason: "Operations carry the sh.unset.* records they read and write." },
  { from: "plugins", to: "plugin-sdk", reason: "A plugin's tests run its backend through the SDK's test harness." },
  { from: "plugins", to: "plugin-contract", reason: "A plugin's tests check its manifest against the contract." },
  { from: "ui", to: "brand", reason: "The shared components draw with brand's tokens and icons." },
  { from: "rendering", to: "brand", reason: "Images use brand's colours, fonts and mark." },
];

const packageEdges = () => {
  const sources = [...new Set(PACKAGE_EDGES.map(({ from }) => from))];
  return [
    {
      name: "package-edges",
      severity: "error",
      comment: "A package imports another only along a listed edge, so a new edge is a reviewed change here.",
      from: { path: "^packages/([^/]+)/", pathNot: sources.map((source) => `^packages/${source}/`) },
      to: { path: "^packages/", pathNot: "^packages/$1/" },
    },
    ...sources.map((source) => ({
      name: "package-edges",
      severity: "error",
      comment: "A package imports another only along a listed edge, so a new edge is a reviewed change here.",
      from: { path: `^packages/${source}/` },
      to: {
        path: "^packages/",
        pathNot: [
          `^packages/${source}/`,
          ...PACKAGE_EDGES.filter(({ from }) => from === source).map(({ to }) => `^packages/${to}/`),
        ],
      },
    })),
  ];
};

const only = (name, pkg, home) => ({
  name,
  severity: "error",
  from: { pathNot: home },
  to: { path: `node_modules/${pkg}/` },
});

/** The scripts that read each app's config declarations, held to those files by `scripts-read-only-config`. */
const CONFIG_READERS = "^scripts/(env-tables|staging-connection-budget\\.test)\\.ts$";

module.exports = {
  forbidden: [
    ...sharedRules({
      unresolvable: [
        { path: "^\\$app/", reason: "SvelteKit's virtual modules, resolved by Vite only." },
        { path: "^\\./\\$types$", reason: "SvelteKit generates ./$types beside each route at sync." },
      ],
      crossApp: [
        {
          path: CONFIG_READERS,
          reason: "Reads each app's config declarations to write and check docs/env and the connection budget.",
        },
        {
          path: "^apps/chat-server-policy/test/server-ops\\.test\\.ts$",
          reason: "Drives a real Synapse through the API's chat adapter; the policy folder has no package.json.",
        },
        {
          path: "^deploy/environments/chatbrowser/space-copy\\.check\\.ts$",
          reason: "Drives a real space host through the API's own client, run by hand against that environment.",
        },
      ],
      packagePaths: [
        {
          path: "^apps/chat-server-policy/test/(ticket|ticket-login\\.test|media-delete\\.test)\\.ts$",
          reason: "Signs tickets as the API does; the policy folder has no package.json to list chat-envelope.",
        },
        {
          path: "^deploy/test/image-worker/(image-worker\\.test|support)\\.ts$",
          reason: "Makes throwaway certificates with server-kit's test helper, which the package does not publish.",
        },
      ],
    }),
    ...packageEdges(),
    {
      name: "scripts-read-only-config",
      severity: "error",
      comment: "A script allowed to read an app's config declarations reaches nothing else in that app.",
      from: { path: CONFIG_READERS },
      to: { path: "^apps/", pathNot: "^apps/[^/]+/src/(config|listen|lib/server/config/web)\\.ts$" },
    },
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
