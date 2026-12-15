import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

type Bind = { type: string; source: string; bind?: { create_host_path?: boolean } };
type Compose = { services: Record<string, { volumes?: Bind[] }> };

const root = join(import.meta.dir, "..");
const compose = Bun.YAML.parse(
  readFileSync(join(root, "deploy", "environments", "staging", "compose.coolify.yaml"), "utf8"),
) as Compose;

// Coolify creates a missing bind source as a directory before it copies the repository, so a file bind it may create
// breaks the deploy the first time that file's path is new.
test("no file bind lets Coolify create its source", () => {
  const creatable = Object.entries(compose.services).flatMap(([name, service]) =>
    (service.volumes ?? [])
      .filter((volume) => volume.type === "bind" && volume.source.startsWith("./"))
      .filter((volume) => statSync(join(root, volume.source)).isFile())
      .filter((volume) => volume.bind?.create_host_path !== false)
      .map((volume) => `${name}: ${volume.source}`),
  );
  expect(creatable).toEqual([]);
});
