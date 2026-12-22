// Background jobs, limits and once-only claims live on staging's queue Valkey, which must never lose them.
import { expect, test } from "bun:test";
import { join } from "node:path";

type Service = {
  image?: string;
  volumes?: unknown[];
  environment?: Record<string, string>;
  command?: string[];
  mem_limit?: string;
};
const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as { services: Record<string, Service> };

test("the queue Valkey never evicts, and answers once a write is on disk", () => {
  const { command = [], volumes = [] } = compose.services["valkey-queue"] ?? {};
  const valueOf = (option: string) => command[command.indexOf(option) + 1];
  expect(valueOf("--maxmemory-policy")).toBe("noeviction");
  expect([valueOf("--appendonly"), valueOf("--appendfsync"), volumes.length]).toEqual(["yes", "always", 1]);
});

test("both Valkeys, CI and the local test services run one version", async () => {
  const root = join(import.meta.dir, "..");
  const ci = (await Bun.file(join(root, ".github", "ci-workspaces.json")).json()) as {
    services: Record<string, Service>;
  };
  const local = Bun.YAML.parse(await Bun.file(join(root, "compose.yaml")).text()) as typeof compose;
  const image = compose.services["valkey-queue"]?.image;
  expect(image).toContain("@sha256:");
  const others = [compose.services.valkey?.image, ci.services.valkey?.image, local.services.valkey?.image];
  expect(others).toEqual([image, image, image]);
});

test("the API reaches the queue Valkey as its own user", () => {
  const environment = compose.services.api?.environment ?? {};
  expect(environment.VALKEY_QUEUE_URL).toBe("redis://valkey-queue:6379");
  expect(environment.VALKEY_QUEUE_USER).toBe("api");
});
