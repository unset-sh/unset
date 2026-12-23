// Module boundaries for backend (CLAUDE.md "Rules").
// Only adapters import outside libraries; the HTTP framework in its controllers is the one exception. Domains model
// product capabilities and import no I/O built-in: I/O reaches them as a port another layer implements. Each vendor SDK
// is imported in exactly one place, so swapping it stays local.

/** Each vendor SDK and the one folder (or file) allowed to import it. A new SDK is a new row, in the same PR. */
const SDK_HOMES = [
  // The HTTP framework: each feature module's controller (index.ts) and schemas (model.ts) but never its service; the
  // HTTP shell in src/server/http/, named file by file (the composition root internal-api.ts, the listener serve.ts, and the
  // problem and schema pieces every model shares, the route guards and their test, and live documentation); and the test
  // that calls the published routes type. A new file in src/server/http/ that needs Elysia is a new name here, reviewed
  // with it.
  {
    sdk: "elysia",
    home: "^(src/server/http/(internal-api|serve|problem|schema|card-schema|document-schema|openapi|route-guards(\\.test)?)\\.ts$|src/modules/[^/]+/(index|model)\\.ts$|scripts/app-type\\.test\\.ts$)",
  },
  // Elysia's OpenAPI plugin serves documentation; Eden calls the published type in its test.
  { sdk: "@elysia/[^/]+", home: "^(src/server/http/openapi\\.ts$|scripts/app-type\\.test\\.ts$)" },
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
      comment: "A domain gets I/O through a port, never from a built-in.",
      from: { path: "^src/domains/" },
      to: { dependencyTypes: ["core"], path: `^(node:)?(${IO_BUILTINS})(/|$)` },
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
        "Shared code underlies every layer, so it never reaches a domain, an adapter, the HTTP layer or the composition root.",
      from: { path: "^src/shared/" },
      to: { path: "^src/(domains|libs|modules|server|wiring)/|^src/main\\.ts$" },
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
      from: { path: "^src/", pathNot: "\\.test\\.ts$|^src/server/http/test-deps/|^src/libs/testing/" },
      to: { path: "^src/libs/testing/" },
    },
    {
      name: "wiring-from-entrypoints",
      severity: "error",
      comment: "The wiring (src/wiring/) builds each process's dependencies; only the processes' entry points call it.",
      from: { path: "^src/", pathNot: "^src/(wiring/|(main|count-duplicates)\\.ts$)" },
      to: { path: "^src/wiring/" },
    },
    {
      name: "server-imports",
      severity: "error",
      comment:
        "The HTTP shell and the background jobs under src/server/ get their adapters from the wiring, never by import; " +
        "the shell's test app takes fakes from src/libs/testing/.",
      from: { path: "^src/server/", pathNot: "\\.test\\.ts$" },
      to: { path: "^src/libs/", pathNot: "^src/libs/testing/index\\.ts$" },
    },
    {
      name: "libs-through-contracts",
      severity: "error",
      comment:
        "An adapter implements a port a module's contracts.ts names, and imports nothing else of the module " +
        "(dependency inversion: the module owns the contract, the adapter depends on it).",
      from: { path: "^src/libs/", pathNot: "\\.test\\.ts$" },
      to: { path: "^src/modules/", pathNot: "^src/modules/[^/]+/contracts\\.ts$" },
    },
    {
      name: "modules-meet-through-contracts",
      severity: "error",
      comment: "A feature module reaches another module only through that module's contracts.ts.",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/", pathNot: ["^src/modules/$1/", "^src/modules/[^/]+/contracts\\.ts$"] },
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
