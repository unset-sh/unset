// The edge never publishes Synapse's /login or /_synapse/* (deploy/services/synapse/README.md, "Addresses"): only
// the chat door and the API sign in, from network `chat`. Nor a DELETE under /room_keys/: only the API deletes an old
// key backup, from network `chat`, on the member's passkey. Reads every Traefik dynamic file and Compose file under
// deploy/, the root compose.yaml and the test ones; needs no Synapse. The edge's real config is not in the repository
// yet: this holds what is.
import { expect, test } from "bun:test";

const ROOT = new URL("../../../", import.meta.url).pathname;
const SYNAPSE = /\bsynapse:8008\b/;
/** The one form a route to Synapse may take: the client API, with every version's /login and backup DELETE cut out. */
const CLIENT_API = "PathPrefix(`/_matrix/client/`)";
const NO_LOGIN = "!PathRegexp(`^/_matrix/client/[^/]+/login`)";
const NO_BACKUP_DELETE = "!(Method(`DELETE`) && PathRegexp(`^/_matrix/client/[^/]+/room_keys/`))";

type Router = { rule?: unknown; service?: unknown };
type Dynamic = {
  http?: {
    routers?: Record<string, Router>;
    services?: Record<string, { loadBalancer?: { servers?: { url?: unknown }[] } }>;
  };
};

const files = (pattern: string) => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: false })];
const parse = async (path: string): Promise<unknown> => Bun.YAML.parse(await Bun.file(`${ROOT}${path}`).text());

/** Every router in a Traefik dynamic file whose service reaches Synapse: "<file> <router>: <rule>". */
async function routesToSynapse(): Promise<string[]> {
  const found: string[] = [];
  for (const path of files("deploy/**/traefik/*.{yaml,yml}")) {
    const dynamic = (await parse(path)) as Dynamic | null;
    const services = dynamic?.http?.services ?? {};
    for (const [name, router] of Object.entries(dynamic?.http?.routers ?? {})) {
      const servers = services[String(router.service)]?.loadBalancer?.servers ?? [];
      if (servers.some((s) => SYNAPSE.test(String(s.url)))) found.push(`${path} ${name}: ${String(router.rule)}`);
    }
  }
  return found;
}

/** Every port a Synapse service publishes on more than loopback: "<file> <service>: <port>". */
async function publishedSynapse(): Promise<string[]> {
  const found: string[] = [];
  for (const path of ["compose.yaml", ...files("deploy/**/compose.yaml"), ...files("apps/*/test/compose.yaml")]) {
    const compose = (await parse(path)) as { services?: Record<string, { ports?: unknown[] }> } | null;
    for (const [name, service] of Object.entries(compose?.services ?? {})) {
      if (!name.startsWith("synapse") || name.endsWith("-db")) continue;
      for (const port of service.ports ?? [])
        if (!String(port).startsWith("127.0.0.1:")) found.push(`${path} ${name}: ${String(port)}`);
    }
  }
  return found;
}

test("a route to Synapse is the client API without /login or a backup DELETE, and nothing else", async () => {
  const routes = await routesToSynapse();
  expect(routes.length).toBeGreaterThan(0);
  const bad = routes.filter(
    (line) => !(line.includes(CLIENT_API) && line.includes(NO_LOGIN) && line.includes(NO_BACKUP_DELETE)),
  );
  expect(bad).toEqual([]);
});

test("the backup rule's pattern covers every version's backup paths", () => {
  const pattern = new RegExp(/PathRegexp\(`(.+)`\)/.exec(NO_BACKUP_DELETE)?.[1] ?? "$^");
  for (const path of ["/_matrix/client/v3/room_keys/version/1", "/_matrix/client/r0/room_keys/keys"])
    expect(pattern.test(path)).toBe(true);
  expect(pattern.test("/_matrix/client/v3/rooms/x/redact/y/z")).toBe(false);
});

test("no Synapse publishes a port beyond loopback", async () => {
  expect(await publishedSynapse()).toEqual([]);
});
