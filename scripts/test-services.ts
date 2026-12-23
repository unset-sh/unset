export type Service = "postgres" | "valkey" | "openfga" | "synapse" | "docker";

export type ServiceInfo = {
  readonly files: readonly string[];
  readonly env: readonly string[];
  readonly start: string;
};

export const SERVICES: Record<Service, ServiceInfo> = {
  postgres: {
    env: ["PGHOST", "PGUSER"],
    start: "docker compose up -d postgres",
    files: [
      "apps/api/src/libs/atproto/pds/card-delete.integration.test.ts",
      "apps/api/src/main.test.ts",
      "apps/api/src/libs/auth/*.integration.test.ts",
      "apps/api/src/libs/postgres/*.integration.test.ts",
      "apps/api/src/libs/openfga/*.integration.test.ts",
      "apps/api/src/libs/postgres/schema.test.ts",
      "apps/api/src/libs/valkey/jobs.integration.test.ts",
      "apps/api/src/wiring/access-removal.integration.test.ts",
      "apps/api/src/app-tests/account-leaving.integration.test.ts",
      "apps/api/src/app-tests/card-visibility.integration.test.ts",
      "apps/api/src/app-tests/chat-contact.integration.test.ts",
      "apps/api/src/app-tests/plugin-permissions.integration.test.ts",
      "apps/api/src/app-tests/plugin-sdk.integration.test.ts",
      "apps/api/src/app-tests/profile-permissions.integration.test.ts",
      "apps/api/src/app-tests/profile-visibility.integration.test.ts",
      "apps/api/src/app-tests/security-email.integration.test.ts",
      "apps/api/src/app-tests/sign-in.integration.test.ts",
      "apps/api/src/app-tests/unfinished-narrowing.integration.test.ts",
      "apps/api/src/app-tests/uploads.integration.test.ts",
      "apps/api/src/wiring/*.integration.test.ts",
      "apps/chat-door/test/*.integration.test.ts",
      "apps/chat/test/passkey-unlock.test.ts",
      "packages/db/src/migrate.test.ts",
      "packages/db/src/roles.test.ts",
      "packages/db/src/*.integration.test.ts",
    ],
  },
  valkey: {
    env: ["VALKEY_URL", "VALKEY_PASSWORD"],
    start: "docker compose up -d valkey",
    files: [
      "apps/api/src/main.test.ts",
      "apps/api/src/libs/valkey/*.test.ts",
      "apps/api/src/wiring/cleanup.integration.test.ts",
      "apps/api/src/wiring/{graph,page}-job.integration.test.ts",
      "apps/api/src/wiring/group-grant-ends.integration.test.ts",
      "apps/api/src/wiring/plugin-{events,leftovers}.integration.test.ts",
      "apps/api/src/app-tests/uploads.integration.test.ts",
      "apps/web/src/lib/server/valkey/buckets.bun.test.ts",
    ],
  },
  openfga: {
    env: [],
    start: "docker compose up -d openfga",
    files: [
      "apps/api/src/main.test.ts",
      "apps/api/src/libs/openfga/*.integration.test.ts",
      "apps/api/src/libs/plugin-sandbox/runner.integration.test.ts",
      "apps/api/src/app-tests/plugin-permissions.integration.test.ts",
      "apps/api/src/app-tests/profile-permissions.integration.test.ts",
      "apps/api/src/app-tests/unfinished-narrowing.integration.test.ts",
      "apps/api/src/wiring/authz.integration.test.ts",
      "packages/authz/src/openfga/model.test.ts",
      "packages/authz/src/openfga/openfga.test.ts",
    ],
  },
  synapse: {
    env: ["SYNAPSE_URL", "SYNAPSE_EXPIRY_URL", "RUSTFS_URL"],
    start:
      "docker compose -p unset-fulltest --profile chat up -d --build --wait synapse rustfs && docker compose -f apps/chat-server-policy/test/compose.yaml up -d --wait",
    files: ["apps/chat-server-policy/test/*.test.ts", "apps/chat/test/*.test.ts"],
  },
  docker: {
    env: ["HEALTH_STACK"],
    start: "HEALTH_STACK=1 (each test starts the compose.yaml beside it itself; it needs only Docker)",
    files: [
      "deploy/test/health/health.test.ts",
      "deploy/test/atproto/atproto.test.ts",
      "deploy/test/edge/edge.test.ts",
      "deploy/test/image-worker/converter.test.ts",
      "deploy/test/image-worker/image-worker.test.ts",
      "deploy/test/image-worker/uploads.test.ts",
    ],
  },
};

export const OPENFGA_DEFAULT_URL = "http://127.0.0.1:8080";

export const filesOf = (services: readonly Service[]): string[] =>
  services.flatMap((service) => [...SERVICES[service].files]);

export const servicesNeededBy = (path: string): Service[] =>
  (Object.keys(SERVICES) as Service[]).filter((service) =>
    SERVICES[service].files.some((pattern) => new Bun.Glob(pattern).match(path)),
  );
