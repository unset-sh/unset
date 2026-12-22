// The staging configuration keeps the health and metrics ports internal: no worker has its health check turned off, no
// service publishes a host port, Traefik routes to neither metrics port, and health.test.ts tests OpenFGA with
// staging's own metrics flags. It also carries the PDS and Tap settings that ../atproto proves on running containers.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const staging = join(root, "deploy/environments/staging");
type Service = {
  command?: string[];
  environment?: Record<string, string>;
  ports?: unknown[];
  secrets?: { source: string; target: string }[];
  healthcheck?: { disable?: boolean };
};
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

test("no service publishes a port on the host, the PDS and Tap included", () => {
  expect(Object.keys(services)).toContain("pds");
  expect(Object.keys(services)).toContain("tap");
  expect(Object.keys(services).filter((name) => services[name]?.ports !== undefined)).toEqual([]);
});

test("the PDS syncs each commit to disk before it acknowledges it", () => {
  expect(services.pds?.environment?.PDS_SQLITE_SYNCHRONOUS_FULL).toBe("true");
});

test("Tap and the indexer read the same admin password from a secret file", () => {
  const secret = { source: "tap_admin_password", target: "/run/secrets/tap_admin_password" };
  expect(services.tap?.secrets).toEqual([secret]);
  expect(services.indexer?.secrets).toContainEqual(secret);
  expect(services.indexer?.environment?.TAP_ADMIN_PASSWORD_FILE).toBe(secret.target);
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
