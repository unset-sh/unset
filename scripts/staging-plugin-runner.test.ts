// A rule about staging's compose file: the plugin runner's container is what holds a plugin that breaks out of or
// overruns its process, so losing one of its limits must be a deliberate change here too.
import { expect, test } from "bun:test";
import { join } from "node:path";

const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as { services: Record<string, Record<string, unknown>> };

test("staging's compose file holds the plugin runner to its memory without swap, its processes, and nothing it can write or gain", () => {
  expect(compose.services["plugin-runner"]).toMatchObject({
    mem_limit: "512m",
    memswap_limit: "512m",
    cpus: 0.5,
    pids_limit: 256,
    read_only: true,
    cap_drop: ["ALL"],
    security_opt: ["no-new-privileges:true"],
  });
});
