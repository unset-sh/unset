// Module boundaries for backend (CLAUDE.md "Rules").
// Only adapters import outside libraries; the HTTP framework in its controllers is the one exception. Domains model
// product capabilities and import no I/O built-in: I/O reaches them as a port another layer implements. Each vendor SDK
// is imported in exactly one place, so swapping it stays local.

/** Each vendor SDK and the one folder (or file) allowed to import it. A new SDK is a new row, in the same PR. */
const SDK_HOMES = [
  // The HTTP framework: each feature's controllers (index.ts) and schemas (model.ts) but never its service; the app
  // (app.ts), its listener (serve.ts) and live documentation (openapi.ts); the problem and schema pieces every model shares
  // and the route guards with their test, named file by file; the health and space-sync routes; and the test that calls the
  // published routes type. A new file in src/shared/ that needs Elysia is a new name here, reviewed with it.
  {
    sdk: "elysia",
    home: "^(src/(app|serve|openapi)\\.ts$|src/shared/http/(problem|schema|card-schema|document-schema|route-guards(\\.test)?)\\.ts$|src/shared/(http/health|ingestion/space-sync)/(index|model)\\.ts$|src/modules/[^/]+/(index|model)\\.ts$|src/modules/[^/]+/[^/]+/(index|model)\\.ts$|scripts/app-type\\.test\\.ts$)",
  },
  // Elysia's OpenAPI plugin serves documentation; Eden calls the published type in its test.
  { sdk: "@elysia/[^/]+", home: "^(src/openapi\\.ts$|scripts/app-type\\.test\\.ts$)" },
  // The authorization engine's SDK belongs to packages/authz/src/openfga/ (root .dependency-cruiser.cjs);
  // the server reaches it only through @unset-sh/authz, so no file here may import it.
  { sdk: "@openfga/[^/]+", home: "^$" },
  // The atproto OAuth client and its key, scope and metadata packages: the atproto adapter.
  { sdk: "@atproto(-labs)?/[^/]+", home: "^src/libs/atproto/" },
  // Better Auth: the auth adapter.
  { sdk: "better-auth", home: "^src/libs/auth/" },
  { sdk: "@better-auth/[^/]+", home: "^src/libs/auth/" },
  // The MCP server SDK: the agents adapter, which serves it behind Better Auth's token check.
  { sdk: "@modelcontextprotocol/[^/]+", home: "^src/libs/auth/agents\\.ts$" },
  { sdk: "drizzle-orm", home: "^src/libs/(auth|postgres)/" },
  // Background jobs, and the Redis client only BullMQ uses: one file owns their connections and lifecycle. Its test
  // asks BullMQ which schedules it holds.
  { sdk: "bullmq", home: "^src/libs/valkey/jobs(\\.integration\\.test)?\\.ts$" },
  { sdk: "ioredis", home: "^src/libs/valkey/jobs\\.ts$" },
  // Outbound mail over SMTP: the mail adapter.
  { sdk: "nodemailer", home: "^src/libs/mail/" },
];

/** Built-ins a domain may not import: I/O arrives as a passed-in dependency. */
const IO_BUILTINS = "fs|net|http|https|http2|dgram|dns|tls|child_process|worker_threads";

/** The one product file that may import node:net. */
const IP_READER = "^src/modules/image/index\\.ts$";

/**
 * Each import by an adapter of a feature's file other than its contracts.ts: adapter, then feature file, below src/. A
 * new one is a new row, reviewed with it; better is to move what the adapter needs into the feature's contracts.ts.
 */
const LIB_FEATURE_IMPORTS = [
  ["libs/atproto/audience-pages.ts", "modules/graph/graph.ts"],
  ["libs/atproto/group-host/group-avatar.ts", "modules/image/upload.ts"],
  ["libs/atproto/group-host/join-form.ts", "modules/communities/join-form.ts"],
  ["libs/atproto/group-host/membership.ts", "modules/communities/tabs.ts"],
  ["libs/atproto/group-host/tab-images.ts", "modules/communities/tabs.ts"],
  ["libs/atproto/group-host/tab-store.ts", "modules/communities/join-form.ts"],
  ["libs/atproto/group-host/tab-store.ts", "modules/communities/tabs.ts"],
  ["libs/atproto/pds/blob-upload.ts", "modules/profile/generated-avatar.ts"],
  ["libs/atproto/pds/page-store.ts", "modules/profile/operations.ts"],
  ["libs/atproto/pds/profile-store.ts", "modules/profile/operations.ts"],
  ["libs/atproto/pds/space-repo.ts", "modules/graph/graph.ts"],
  ["libs/atproto/public-image.ts", "modules/image/upload.ts"],
  ["libs/atproto/space-fence.check.ts", "modules/account/export.ts"],
  ["libs/atproto/space-fence.check.ts", "modules/page/audience-copies.ts"],
  ["libs/atproto/space-fence.check.ts", "modules/page/card-visibility.ts"],
  ["libs/auth/accounts.ts", "modules/account/erasure.ts"],
  ["libs/auth/member-user.ts", "modules/account/export.ts"],
  ["libs/auth/user-erasure.ts", "modules/account/erasure.ts"],
  ["libs/avatar/draw.ts", "modules/profile/generated-avatar.ts"],
  ["libs/image-worker/index.ts", "modules/image/upload.ts"],
  ["libs/image-worker/kept.ts", "modules/image/upload.ts"],
  ["libs/openfga/index.ts", "modules/plugins/broker.ts"],
  ["libs/ozone/index.ts", "modules/image/upload.ts"],
  ["libs/plugin-data/index.ts", "modules/plugins/broker.ts"],
  ["libs/plugin-sandbox/index.ts", "modules/plugins/broker.ts"],
  ["libs/plugin-store/catalog.ts", "modules/plugins/broker.ts"],
  ["libs/plugin-store/index.ts", "modules/plugins/broker.ts"],
  ["libs/postgres/appview-index.ts", "modules/search/people.ts"],
  ["libs/postgres/discoverability-store.ts", "modules/profile/discoverability/discoverability.ts"],
  ["libs/postgres/erased-members.ts", "modules/account/erasure.ts"],
  ["libs/postgres/evidence-store.ts", "modules/image/evidence.ts"],
  ["libs/postgres/member-export.ts", "modules/account/export.ts"],
  ["libs/postgres/member-rows.ts", "modules/account/erasure.ts"],
  ["libs/postgres/notification-store.ts", "modules/notifications/store.ts"],
  ["libs/postgres/page-unpublished.ts", "modules/page/copies.ts"],
  ["libs/postgres/plugin-installations.ts", "modules/plugins/broker.ts"],
  ["libs/valkey/image-drafts.ts", "modules/image/served.ts"],
  ["libs/valkey/image-drafts.ts", "modules/image/upload.ts"],
  ["libs/valkey/notification-settings.ts", "modules/preferences/notification-settings/settings.ts"],
  ["libs/valkey/plugin-run-slots.ts", "modules/plugins/broker.ts"],
  ["libs/atproto/group-host/revoke.ts", "modules/account/erasure.ts"],
  ["libs/postgres/test-erasure.ts", "modules/account/erasure.ts"],
];
const exactly = (path) => `^src/${path.replaceAll(".", "\\.")}$`;

const sharedRules = require("../../.dependency-cruiser.shared.cjs");

module.exports = {
  forbidden: [
    ...sharedRules(),
    // Bun's isolated install resolves a package to the workspace root's node_modules/.bun/<name>@<version>/node_modules/
    // <name>/, so each rule matches the package's own folder wherever it sits, not only a local node_modules. The rules
    // govern this app's own files; a workspace package the server imports keeps its own (root .dependency-cruiser.cjs).
    ...SDK_HOMES.map(({ sdk, home }) => ({
      name: `sdk-home:${sdk}`,
      severity: "error",
      comment: `${sdk} is imported only from ${home}.`,
      from: { path: "^(src|scripts|api)/", pathNot: home },
      to: { dependencyTypes: ["npm", "npm-dev"], path: `(^|/)node_modules/${sdk}/` },
    })),
    {
      name: "access-home",
      severity: "error",
      comment:
        "The authz engine is reached only through the OpenFGA adapter; its pure visibility policy is shared with web.",
      from: { path: "^(src|scripts)/", pathNot: "^src/libs/openfga/" },
      to: { path: "^\\.\\./\\.\\./packages/authz/", pathNot: "^\\.\\./\\.\\./packages/authz/src/visibility\\.ts$" },
    },
    {
      name: "db-home",
      severity: "error",
      comment:
        "packages/db (the app schema and Drizzle helpers) is reached through the Postgres adapter and the stores wiring's ping.",
      from: {
        path: "^(src|scripts)/",
        pathNot: "^src/(libs/postgres/|libs/auth/|wiring/stores\\.ts$)",
      },
      to: { path: "^\\.\\./\\.\\./packages/db/" },
    },
    {
      name: "auth-schema-home",
      severity: "error",
      comment: "The auth adapter reaches packages/db only for Better Auth's tables (src/auth-schema.ts).",
      from: { path: "^src/libs/auth/" },
      to: { path: "^\\.\\./\\.\\./packages/db/", pathNot: "^\\.\\./\\.\\./packages/db/src/auth-schema\\.ts$" },
    },
    {
      name: "avatar-home",
      severity: "error",
      comment:
        "packages/avatar and packages/rendering (the generated avatar and its native renderer) are reached only " +
        "through the avatar adapter, which implements the profile domain's drawing port.",
      from: { path: "^(src|scripts)/", pathNot: "^src/libs/avatar/" },
      to: { path: "^\\.\\./\\.\\./packages/(avatar|rendering)/" },
    },
    {
      name: "bun-home",
      severity: "error",
      comment:
        "The `bun` module (Bun.sql, Bun's Redis client, Bun's S3 signing) is reached only through the Postgres, Valkey, " +
        "media bucket, plugin store and plugin data adapters and packages/db.",
      from: {
        pathNot: "^(src/libs/(postgres|valkey|media-bucket|plugin-store|plugin-data)/|\\.\\./\\.\\./packages/db/)",
      },
      // dependency-cruiser resolves `bun` to its type package, @types/bun, or leaves it a bare core name without one.
      to: { path: "^bun$|(^|/)node_modules/@types/bun/" },
    },
    {
      name: "egress-home",
      severity: "error",
      comment: "Outbound network built-ins live in the egress guard, so every caller-influenced request is vetted.",
      from: { pathNot: "^src/libs/egress/" },
      to: { dependencyTypes: ["core"], path: "^(node:)?(dns|dns/promises|http|https|http2|tls|dgram)$" },
    },
    {
      name: "domain-no-io",
      severity: "error",
      comment: "Product rules get I/O through a port, never from a built-in; tests may read a file.",
      from: { path: "^src/(domains|modules|shared|utils)/", pathNot: ["\\.test\\.ts$", IP_READER] },
      to: { dependencyTypes: ["core"], path: `^(node:)?(${IO_BUILTINS})(/|$)` },
    },
    {
      name: "domain-no-io",
      severity: "error",
      comment:
        "The picture routes check an address with node:net's isIP, which opens nothing; the scan rule api-net-is-ip-only " +
        "refuses its other names.",
      from: { path: IP_READER },
      to: { dependencyTypes: ["core"], path: `^(node:)?(${IO_BUILTINS})(/|$)`, pathNot: "^(node:)?net$" },
    },
    {
      name: "outside-libraries-in-libs",
      severity: "error",
      comment:
        "Only adapters import outside libraries; routes and product rules call them through ports. The HTTP " +
        "framework is the one exception, held to its own homes by sdk-home:elysia.",
      from: { path: "^src/", pathNot: "^src/libs/" },
      to: {
        dependencyTypes: ["npm", "npm-peer", "npm-optional"],
        pathNot: "(^|/)node_modules/(elysia|@elysia/[^/]+)/",
      },
    },
    {
      name: "outside-libraries-in-libs",
      severity: "error",
      comment: "Outside adapters, test tools (dev dependencies, such as fast-check) stay in tests.",
      from: { path: "^src/", pathNot: ["^src/libs/", "\\.test\\.ts$"] },
      to: { dependencyTypes: ["npm-dev"], pathNot: "(^|/)node_modules/(elysia|@elysia/[^/]+)/" },
    },
    {
      name: "domain-inward-only",
      severity: "error",
      comment: "A domain never reaches an adapter, the HTTP layer or the composition root; they depend on it.",
      from: { path: "^src/domains/" },
      to: { path: "^src/(libs|modules|server|wiring)/|^src/main\\.ts$" },
    },
    {
      name: "shared-inward-only",
      severity: "error",
      comment:
        "Shared code underlies every feature, so it never reaches one, an adapter, the app or the composition root.",
      from: { path: "^src/shared/" },
      to: { path: "^src/(domains|libs|modules|server|wiring|app-tests)/|^src/(main|app|serve|openapi)\\.ts$" },
    },
    {
      name: "utils-import-nothing",
      severity: "error",
      comment: "A helper in src/utils/ is pure: it knows nothing else of this app.",
      from: { path: "^src/utils/" },
      to: { path: "^src/", pathNot: "^src/utils/" },
    },
    {
      name: "page-below-profile",
      severity: "error",
      comment:
        "Page rules know nothing of profiles or picture uploads, not even their types; what they share is in " +
        "src/shared/records/. Profiles build on pages, so the reverse would be a circle.",
      from: { path: "^src/domains/page/" },
      to: { path: "^src/domains/(profile|image)/" },
    },
    {
      name: "image-stands-alone",
      severity: "error",
      comment: "Picture uploads know nothing of the pages and profiles that use them.",
      from: { path: "^src/domains/image/" },
      to: { path: "^src/domains/(page|profile)/" },
    },
    {
      name: "modules-through-ports",
      severity: "error",
      comment:
        "A feature module is handed the clients it uses (its plugin's parameters) and never imports a lib, its " +
        "config or the wiring; its tests may take fakes from src/libs/testing/.",
      from: { path: "^src/modules/" },
      to: {
        path: "^src/(libs|wiring)/|^src/main\\.ts$",
        pathNot: "^src/libs/testing/index\\.ts$",
      },
    },
    {
      name: "fakes-in-tests",
      severity: "error",
      comment: "The fake clients (src/libs/testing/) serve tests and the HTTP shell's test helpers only.",
      from: { path: "^src/", pathNot: "\\.test\\.ts$|^src/app-tests/test-deps/|^src/libs/testing/" },
      to: { path: "^src/libs/testing/" },
    },
    {
      name: "wiring-from-entrypoints",
      severity: "error",
      comment:
        "The wiring (src/wiring/) builds each process's dependencies; only the processes' entry points, and tests of the whole app, call it.",
      from: { path: "^src/", pathNot: "^src/(wiring/|(main|count-duplicates)\\.ts$|app-tests/.+\\.test\\.ts$)" },
      to: { path: "^src/wiring/" },
    },
    {
      name: "server-imports",
      severity: "error",
      comment:
        "The app, its listener and the jobs under src/server/ get their adapters from the wiring, never by import; " +
        "the test app takes fakes from src/libs/testing/.",
      from: { path: "^src/(server/|app-tests/|(app|serve|openapi)\\.ts$)", pathNot: "\\.test\\.ts$" },
      to: { path: "^src/libs/", pathNot: "^src/libs/testing/index\\.ts$" },
    },
    ...[null, ...new Set(LIB_FEATURE_IMPORTS.map(([adapter]) => adapter))].map((adapter) => ({
      name: "libs-through-contracts",
      severity: "error",
      comment:
        "An adapter implements a port a feature's contracts.ts names, and imports nothing else of the feature but what " +
        "LIB_FEATURE_IMPORTS names (dependency inversion: the feature owns the contract, the adapter depends on it).",
      from:
        adapter === null
          ? { path: "^src/libs/", pathNot: ["\\.test\\.ts$", ...LIB_FEATURE_IMPORTS.map(([named]) => exactly(named))] }
          : { path: exactly(adapter) },
      to: {
        path: "^src/modules/",
        pathNot: [
          "^src/modules/.+/contracts\\.ts$",
          ...LIB_FEATURE_IMPORTS.filter(([named]) => named === adapter).map(([, file]) => exactly(file)),
        ],
      },
    })),
    {
      name: "features-below-app",
      severity: "error",
      comment: "The app is built from the features, so none of them imports it; their route tests call the test app.",
      from: { path: "^src/modules/", pathNot: "\\.test\\.ts$" },
      to: { path: "^src/(app|serve|openapi)\\.ts$|^src/app-tests/" },
    },
    {
      name: "contracts-are-types",
      severity: "error",
      comment: "Features share types through contracts.ts, never running code; an exception is named here.",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/.+/contracts\\.ts$", pathNot: "^src/modules/$1/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "modules-meet-through-contracts",
      severity: "error",
      comment: "A feature module reaches another module only through that module's contracts.ts.",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/", pathNot: ["^src/modules/$1/", "^src/modules/.+/contracts\\.ts$"] },
    },
  ],
  options: {
    // dependency-cruiser 18.7.2 reads TypeScript only through typescript <7, so it parses with swc instead.
    parser: "swc",
    doNotFollow: { path: "node_modules" },
    // Imports these rules must refuse; scripts/boundaries.test.ts cruises them on their own.
    exclude: { path: "^scripts/boundary-fixtures/" },
    // dependency-cruiser sets exportsFields to [] by default, so a package that publishes only an `exports` map
    // would never resolve and would escape every path rule.
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
};
