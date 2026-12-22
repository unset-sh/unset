// The staging configuration keeps the health and metrics ports internal: no worker has its health check turned off,
// OpenFGA and Synapse publish no port, Traefik routes to neither metrics port, and health.test.ts tests OpenFGA with
// staging's own metrics flags.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const staging = join(root, "deploy/environments/staging");
type Service = { command?: string[]; ports?: unknown[]; healthcheck?: { disable?: boolean } };
const read = (path: string) => Bun.YAML.parse(readFileSync(path, "utf8")) as { services: Record<string, Service> };
const services = read(join(staging, "compose.coolify.yaml")).services;

test("the workers keep the image's health check", () => {
  for (const name of ["graph-worker", "plugin-worker", "indexer"]) {
    expect({ name, disabled: services[name]?.healthcheck?.disable === true }).toEqual({ name, disabled: false });
  }
});

test("openfga and synapse publish no port", () => {
  expect(services.openfga?.ports).toBeUndefined();
  expect(services.synapse?.ports).toBeUndefined();
});

test("traefik routes to neither metrics port", () => {
  const routed = (text: string) => /openfga:2112|synapse:9000/.test(text);
  const files = readdirSync(join(staging, "traefik")).filter((name) => name.endsWith(".yaml"));
  expect(files).toContain("web.yaml");
  expect(files.filter((file) => routed(readFileSync(join(staging, "traefik", file), "utf8")))).toEqual([]);
  for (const planted of ["url: http://openfga:2112", "url: http://synapse:9000"]) expect(routed(planted)).toBe(true);
});

test("the health stack runs openfga with staging's metrics flags", () => {
  const flags = (command: string[] | undefined) => (command ?? []).filter((arg) => arg.startsWith("--metrics-"));
  const tested = read(join(import.meta.dir, "compose.yaml")).services.openfga?.command;
  expect(flags(services.openfga?.command)).toEqual(["--metrics-enabled=true", "--metrics-addr=0.0.0.0:2112"]);
  expect(flags(tested)).toEqual(flags(services.openfga?.command));
});
