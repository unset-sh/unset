// Limits, once-only claims and picture drafts live on staging's queue Valkey, which must never evict them.
import { expect, test } from "bun:test";
import { join } from "node:path";

type Service = { environment?: Record<string, string>; command?: string[]; mem_limit?: string };
const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as { services: Record<string, Service> };

test("the queue Valkey never evicts", () => {
  const command = compose.services["valkey-queue"]?.command ?? [];
  expect(command[command.indexOf("--maxmemory-policy") + 1]).toBe("noeviction");
});

test("the API reaches the queue Valkey as its own user", () => {
  const environment = compose.services.api?.environment ?? {};
  expect(environment.VALKEY_QUEUE_URL).toBe("redis://valkey-queue:6379");
  expect(environment.VALKEY_QUEUE_USER).toBe("api");
});
