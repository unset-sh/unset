import { expect, test } from "bun:test";
import { join } from "node:path";
import { SERVICES, servicesNeededBy, type Service } from "./test-services.ts";

const root = join(import.meta.dir, "..");

const markers: Record<Service, RegExp> = {
  postgres: /startTestPostgres\(|startIndexDatabase\(|startDoorDatabase\(/,
  valkey: /process\.env\.VALKEY_URL/,
  openfga: /process\.env\.FGA_URL|startTestOpenFga\(/,
  synapse: /process\.env\.SYNAPSE|env\("SYNAPSE_URL"\)/,
  docker: /process\.env\.HEALTH_STACK/,
};

const testFiles = [...new Bun.Glob("{apps,packages}/**/*.test.ts").scanSync({ cwd: root })].filter(
  (path) => !path.includes("node_modules") && !path.includes("/dist/") && !path.includes("/build/"),
);

test("every pattern names at least one test file", () => {
  for (const [service, info] of Object.entries(SERVICES)) {
    for (const pattern of info.files) {
      const found = [...new Bun.Glob(pattern).scanSync({ cwd: root })];
      expect({ service, pattern, found: found.length > 0 }).toEqual({ service, pattern, found: true });
    }
  }
});

/** The services `source` reaches that `path` is not listed under. */
const unlistedIn = (path: string, source: string) =>
  (Object.entries(markers) as [Service, RegExp][])
    .filter(([service, marker]) => marker.test(source) && !servicesNeededBy(path).includes(service))
    .map(([service]) => `${path}: ${service}`);

test("a test that reads a service's variables is listed under that service", async () => {
  const unlisted: string[] = [];
  for (const path of testFiles) {
    if (path.startsWith("apps/web/")) continue;
    unlisted.push(...unlistedIn(path, await Bun.file(join(root, path)).text()));
  }
  expect(unlisted).toEqual([]);
});

test.each<[Service, string]>([
  ["postgres", "await startTestPostgres()"],
  ["valkey", "process.env.VALKEY_URL"],
  ["openfga", "await startTestOpenFga(fetch)"],
  ["synapse", 'env("SYNAPSE_URL")'],
  ["docker", "process.env.HEALTH_STACK"],
])("an unlisted test that uses %s is found", (service, source) => {
  expect(unlistedIn("apps/api/src/planted.test.ts", source)).toEqual([`apps/api/src/planted.test.ts: ${service}`]);
});
