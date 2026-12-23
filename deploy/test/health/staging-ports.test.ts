// The staging configuration keeps the health and metrics ports internal: the indexer keeps its health check, no
// service publishes a host port, and Traefik does not route to Synapse's metrics port.
// It also carries the PDS and Tap settings that ../atproto proves on running containers.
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

test("the indexer keeps the image's health check", () => {
  expect(Object.keys(services)).toContain("indexer");
  expect(services.indexer?.healthcheck?.disable).not.toBe(true);
});

test("synapse publishes no port", () => {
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

test("traefik does not route to synapse's metrics port", () => {
  const routed = (text: string) => /synapse:9000/.test(text);
  const files = readdirSync(join(staging, "traefik")).filter((name) => name.endsWith(".yaml"));
  expect(files).toContain("web.yaml");
  expect(files.filter((file) => routed(readFileSync(join(staging, "traefik", file), "utf8")))).toEqual([]);
  expect(routed("url: http://synapse:9000")).toBe(true);
});

test("traefik routes to the public services alone, and the API takes no caller without a certificate", () => {
  type Servers = { loadBalancer?: { servers?: { url?: string; address?: string }[] } };
  type Routes = Partial<Record<"http" | "tcp" | "udp", { services?: Record<string, Servers> }>>;
  const folder = join(staging, "traefik");
  const targets = new Set<string>();
  for (const file of readdirSync(folder)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()) {
    const routes = Bun.YAML.parse(readFileSync(join(folder, file), "utf8")) as Routes;
    for (const part of [routes.http, routes.tcp, routes.udp])
      for (const service of Object.values(part?.services ?? {}))
        for (const { url, address } of service.loadBalancer?.servers ?? [])
          targets.add(new URL(url ?? `tcp://${address}`).hostname);
  }
  // The API shares two networks with Traefik (chat, pds-api), so these files and its certificate keep it private.
  expect([...targets].sort()).toEqual([
    "127.0.0.1",
    "chat-door",
    "group-host",
    "group-host-console",
    "ozone",
    "pds",
    ...["amara", "jordan", "kenji", "maya"].map((name) => `personas-${name}`),
    "synapse",
    "web",
  ]);
  // Outside dev and test the API refuses to start without this CA (apps/api/src/config.ts).
  expect(services.api?.environment?.UNSET_ENV).toBe("prod");
  expect(services.api?.environment?.INTERNAL_TLS_CLIENT_CA_FILE).toBe("/run/secrets/api_client_ca");
});
