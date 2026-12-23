// The edge lets through to Synapse only the client-server calls the chat page makes (client-allowlist.json, generated
// by client-routes.ts); everything else falls through to the chat door's 404. Routes requests through each environment's
// Traefik files as Traefik would; needs no Synapse.
import { describe, expect, test } from "bun:test";
import { BlockList } from "node:net";
import { ALLOWLIST, allowed, GENERATED, traefikRoutes } from "../../../deploy/services/matrix/client-routes.ts";

const ROOT = new URL("../../../", import.meta.url).pathname;
const SYNAPSE = /\bsynapse:8008\b/;

type Router = { rule?: unknown; service?: unknown; priority?: unknown; middlewares?: unknown; entryPoints?: string[] };
type Dynamic = {
  http?: {
    routers?: Record<string, Router>;
    middlewares?: Record<
      string,
      {
        inFlightReq?: { amount?: unknown };
        buffering?: unknown;
        forwardAuth?: { address?: unknown };
        rateLimit?: { sourceCriterion?: { ipStrategy?: { depth?: unknown } } };
      }
    >;
    services?: Record<string, { loadBalancer?: { servers?: { url?: unknown }[] } }>;
  };
};

const files = (pattern: string) => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: false })];
const parse = async (path: string): Promise<unknown> => Bun.YAML.parse(await Bun.file(`${ROOT}${path}`).text());

/** `client` is the address the connection comes from; without one it is a visitor from outside. */
type Request = { readonly host: string; readonly method: string; readonly path: string; readonly client?: string };
const VISITOR = "203.0.113.7";

/**
 * A Traefik v3 rule as a predicate: Host, ClientIP, Method, Path, PathPrefix and PathRegexp matchers joined by `&&`, `||`, `!` and
 * parentheses, the only forms these files use; anything else throws.
 */
function matcher(rule: string): (request: Request) => boolean {
  const tokens = rule.match(/[A-Za-z]+\(`[^`]*`\)|&&|\|\||!|\(|\)/gu) ?? [];
  if (tokens.join("") !== rule.replace(/\s+/gu, "")) throw new Error(`unread rule: ${rule}`);
  let at = 0;
  const primary = (): ((r: Request) => boolean) => {
    const token = tokens[at++] ?? "";
    if (token === "!") {
      const inner = primary();
      return (r) => !inner(r);
    }
    if (token === "(") {
      const inner = or();
      at++;
      return inner;
    }
    const [, name = "", arg = ""] = /^([A-Za-z]+)\(`([^`]*)`\)$/u.exec(token) ?? [];
    if (name === "Host") return (r) => r.host === arg;
    if (name === "HostRegexp") return (r) => new RegExp(arg, "u").test(r.host);
    if (name === "ClientIP") {
      const [network = "", prefix = "32"] = arg.split("/");
      const range = new BlockList();
      range.addSubnet(network, Number(prefix));
      return (r) => range.check(r.client ?? VISITOR);
    }
    if (name === "Method") return (r) => r.method === arg;
    if (name === "Path") return (r) => r.path === arg;
    if (name === "PathPrefix") return (r) => r.path.startsWith(arg);
    if (name === "PathRegexp")
      return arg.startsWith("(?i)")
        ? (r) => new RegExp(arg.slice(4), "iu").test(r.path)
        : (r) => new RegExp(arg, "u").test(r.path);
    throw new Error(`unknown matcher ${token}`);
  };
  const and = () => {
    let left = primary();
    while (tokens[at] === "&&") {
      at++;
      const [l, r] = [left, primary()];
      left = (q) => l(q) && r(q);
    }
    return left;
  };
  const or = (): ((r: Request) => boolean) => {
    let left = and();
    while (tokens[at] === "||") {
      at++;
      const [l, r] = [left, and()];
      left = (q) => l(q) || r(q);
    }
    return left;
  };
  return or();
}

/** Every router of an environment's Traefik files, with whether its service is Synapse. */
async function environment(dir: string) {
  const routers: { name: string; rule: string; priority: number; synapse: boolean; match: (r: Request) => boolean }[] =
    [];
  const dynamics = await Promise.all(files(`${dir}/*.{yaml,yml}`).map(async (path) => (await parse(path)) as Dynamic));
  const services = Object.assign({}, ...dynamics.map((d) => d.http?.services ?? {})) as NonNullable<
    NonNullable<Dynamic["http"]>["services"]
  >;
  for (const dynamic of dynamics)
    for (const [name, router] of Object.entries(dynamic.http?.routers ?? {})) {
      const rule = String(router.rule);
      const servers = services[String(router.service)]?.loadBalancer?.servers ?? [];
      routers.push({
        name,
        rule,
        priority: typeof router.priority === "number" ? router.priority : rule.length,
        synapse: servers.some((s) => SYNAPSE.test(String(s.url))),
        match: matcher(rule),
      });
    }
  /** Whether Traefik sends `request` to Synapse. */
  return (request: Request) =>
    routers.filter((r) => r.match(request)).sort((a, b) => b.priority - a.priority)[0]?.synapse === true;
}

const ENVIRONMENTS = [
  { dir: "deploy/environments/chatbrowser/traefik", host: "local.unset.cc" },
  { dir: "deploy/environments/staging/traefik", host: "staging.unset.cc" },
] as const;

const C = "/_matrix/client/v3";
/** Calls a member's stolen chat token must not make, each refused at the edge. */
const REFUSED: readonly [string, string][] = [
  ["DELETE", `${C}/room_keys/version/1`],
  ["DELETE", `${C}/room_keys/keys`],
  ["DELETE", `${C}/room_keys/keys/!r:unset.test/s`],
  ["PUT", `${C}/room_keys/version/1`],
  ["POST", `${C}/account/deactivate`],
  ["POST", `${C}/delete_devices`],
  ["DELETE", `${C}/devices/ABCDEFGHIJ`],
  ["PUT", `${C}/devices/ABCDEFGHIJ`],
  ["POST", `${C}/account/password`],
  ["POST", `${C}/account/3pid/add`],
  ["GET", `${C}/account/3pid`],
  ["POST", `${C}/user_directory/search`],
  ["GET", `${C}/directory/room/%23a:unset.test`],
  ["GET", `${C}/publicRooms`],
  // Media: only the encrypted attachment's upload and its authenticated download.
  ["GET", "/_matrix/media/v3/download/unset.test/x"],
  ["GET", "/_matrix/media/r0/download/unset.test/x"],
  ["GET", "/_matrix/client/v1/media/download/unset.test/x/name.jpg"],
  ["GET", "/_matrix/client/v1/media/thumbnail/unset.test/x"],
  ["GET", "/_matrix/media/v3/thumbnail/unset.test/x"],
  ["GET", "/_matrix/client/v1/media/preview_url"],
  ["GET", "/_matrix/media/v3/preview_url"],
  ["GET", "/_matrix/media/v3/config"],
  ["POST", "/_matrix/media/v1/upload"],
  ["POST", "/_matrix/media/r0/upload"],
  ["POST", "/_matrix/media/v1/create"],
  ["PUT", "/_matrix/media/v3/upload/unset.test/x"],
  ["DELETE", "/_matrix/media/v3/upload"],
  ["POST", "/_synapse/admin/v1/register"],
  ["GET", "/_synapse/admin/v2/users"],
  ["POST", "/_synapse/client/unset/server-login"],
  ["GET", `${C}/login`],
  ["POST", `${C}/login`],
  ["POST", "/_matrix/client/r0/login"],
  ["POST", `${C}/logout/all`],
  ["GET", `${C}/account/whoami`],
  ["PUT", `${C}/rooms/!r:unset.test/send/m.room.message/m1`],
  ["PUT", `${C}/rooms/!r:unset.test/state/m.room.name/`],
  ["POST", `${C}/rooms/!r:unset.test/invite`],
  ["PUT", `${C}/user/@u:unset.test/account_data/any.other.type`],
  // The archive is the only copy of an old key's vault: only the door appends to it (archive-vault), only the API empties it.
  ["PUT", `${C}/user/@u:unset.test/account_data/sh.unset.chat.archived_vaults`],
  // Only the API writes it, beside the block record, so a chat token cannot undo a block.
  ["PUT", `${C}/user/@u:unset.test/account_data/m.ignored_user_list`],
  ["POST", "/_synapse/client/unset/archive-vault"],
  // Only the API deletes a member's uploads, with its erase key.
  ["POST", "/_synapse/client/unset/media/delete"],
  // Only the API vouches that two members are friends.
  ["POST", "/_synapse/client/unset/friend"],
  ["PUT", `${C}/sendToDevice/m.secret.send/m1`],
  ["GET", "/_matrix/client/r0/sync"],
  ["GET", "/_matrix/federation/v1/version"],
  ["GET", "/_matrix/key/v2/server"],
];

test("each environment's generated routes are the allowlist's, up to date", async () => {
  for (const { file, host } of GENERATED) expect(await Bun.file(`${ROOT}${file}`).text()).toBe(traefikRoutes(host));
});

test("only the generated files route to Synapse", async () => {
  const generated = new Set<string>(GENERATED.map((g) => g.file));
  const others: string[] = [];
  for (const path of files("deploy/**/traefik/*.{yaml,yml}")) {
    if (generated.has(path)) continue;
    const dynamic = (await parse(path)) as Dynamic | null;
    for (const service of Object.values(dynamic?.http?.services ?? {}))
      if (service.loadBalancer?.servers?.some((s) => SYNAPSE.test(String(s.url)))) others.push(path);
  }
  expect(others).toEqual([]);
});

describe.each(ENVIRONMENTS)("the edge in $dir", ({ dir, host }) => {
  test("lets every allowlisted call through to Synapse", async () => {
    const routes = await environment(dir);
    const blocked = ALLOWLIST.flatMap((entry) =>
      entry.methods
        .filter((method) => !routes({ host, method, path: entry.example }))
        .map((m) => `${m} ${entry.example}`),
    );
    expect(blocked).toEqual([]);
  });

  test("refuses the dangerous calls and everything not listed", async () => {
    const routes = await environment(dir);
    expect(REFUSED.filter(([method, path]) => routes({ host, method, path })).map((c) => c.join(" "))).toEqual([]);
  });
});

test("each entry's example matches its own pattern, and no dangerous call any pattern", () => {
  for (const entry of ALLOWLIST) expect(new RegExp(entry.path, "u").test(entry.example)).toBe(true);
  expect(REFUSED.filter(([method, path]) => allowed(method, path))).toEqual([]);
});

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

test("the edge holds no body in memory and lets one address have two uploads open, on that route alone", async () => {
  const UPLOAD = "/_matrix/media/v3/upload";
  for (const { file, host } of GENERATED) {
    const { http } = (await parse(file)) as Dynamic;
    expect(Object.values(http?.middlewares ?? {}).filter((m) => m.buffering !== undefined)).toEqual([]);
    const limits = Object.entries(http?.routers ?? {}).map(([, router]) => {
      const [middleware] = Array.isArray(router.middlewares) ? (router.middlewares as string[]) : [];
      const amount = middleware === undefined ? null : http?.middlewares?.[middleware]?.inFlightReq?.amount;
      return {
        upload: matcher(String(router.rule))({ host: host ?? "local.unset.cc", method: "POST", path: UPLOAD }),
        amount,
      };
    });
    expect(limits.filter((l) => l.amount !== null)).toEqual([{ upload: true, amount: 2 }]);
  }
});

test("an upload reaches Synapse only once its token passes whoami, so no anonymous body is spooled", async () => {
  for (const { file, host } of GENERATED) {
    const { http } = (await parse(file)) as Dynamic;
    const guarded = Object.values(http?.routers ?? {}).filter(
      (router) => Array.isArray(router.middlewares) && router.middlewares.includes("matrix-signed-in"),
    );
    const upload = { host: host ?? "local.unset.cc", method: "POST", path: "/_matrix/media/v3/upload" };
    expect(guarded.map((router) => matcher(String(router.rule))(upload))).toEqual([true]);
    expect(http?.middlewares?.["matrix-signed-in"]?.forwardAuth?.address).toBe(
      "http://synapse:8008/_matrix/client/v3/account/whoami",
    );
  }
});

test("no Synapse publishes a port beyond loopback", async () => {
  expect(await publishedSynapse()).toEqual([]);
});

// The wildcard PDS tunnel passes TLS through. A different HTTP Host must not select web/chat on that listener.
test("staging isolates the PDS listener from every web and chat router", async () => {
  const compose = (await parse("deploy/environments/staging/compose.coolify.yaml")) as {
    services: Record<string, { command?: string[]; ports?: unknown[]; environment?: Record<string, string> }>;
  };
  expect(compose.services.pds?.environment?.PDS_HOSTNAME).toBe("staging.unset.ac");
  expect(compose.services.pds?.environment?.PDS_SERVICE_HANDLE_DOMAINS).toBe(".staging.unset.name");
  const pdsRoute = (await parse("deploy/environments/staging/traefik/pds.yaml")) as {
    http: { routers: { pds: { tls: { domains: { main: string; sans: string[] }[] } } } };
  };
  expect(pdsRoute.http.routers.pds.tls.domains).toEqual([
    { main: "staging.unset.ac", sans: ["*.staging.unset.name", "*.staging.unset.ac"] },
  ]);
  const command = compose.services.traefik?.command ?? [];
  const defaults = command.flatMap((arg) => /^--entrypoints\.([a-z]+)\.asdefault=true$/u.exec(arg)?.slice(1) ?? []);
  expect(defaults).toEqual(["websecure"]);
  for (const [name, port] of [
    ["websecure", 8443],
    ["pdssecure", 8444],
    ["pdsapex", "127.0.0.1:8445"],
    ["pdsinternal", 443],
  ] as const) {
    expect(command).toContain(`--entrypoints.${name}.address=${typeof port === "number" ? `:${port}` : port}`);
    expect(command).toContain(`--entrypoints.${name}.http.tls=true`);
    expect(command).toContain(`--entrypoints.${name}.http.aliasheadersstrategy=delete`);
  }
  expect(Object.values(compose.services).flatMap((service) => service.ports ?? [])).toEqual([]);
  // The PDS, Ozone (its moderation service), the group host and the persona testers (apps/personas, whose names
  // otherwise answer 418) are the only services on the PDS listener.
  const testers = ["persona-maya", "persona-kenji", "persona-amara", "persona-jordan"];
  const onPdsListener = new Set(["pds", "ozone", "group-host", "group-host-console", ...testers, "noop@internal"]);
  const routes: {
    name: string;
    entryPoints: string[];
    service: unknown;
    priority: number;
    match: (r: Request) => boolean;
  }[] = [];
  for (const file of files("deploy/environments/staging/traefik/*.yaml")) {
    const dynamic = (await parse(file)) as Dynamic;
    for (const [name, router] of Object.entries(dynamic.http?.routers ?? {})) {
      const entryPoints = router.entryPoints ?? defaults;
      // The API's own listener (pds-api) has one router, to the PDS by its own name.
      const expected =
        name === "pds-internal"
          ? ["pdsinternal"]
          : name === "pds" || name === "pds-passwords"
            ? ["pdsapex"]
            : onPdsListener.has(String(router.service))
              ? ["pdssecure"]
              : ["websecure"];
      expect(entryPoints).toEqual(expected);
      routes.push({
        name,
        entryPoints,
        service: router.service,
        priority: typeof router.priority === "number" ? router.priority : String(router.rule).length,
        match: matcher(String(router.rule)),
      });
    }
  }
  // The API's listener is asked from the API's network (pds-api in compose.yaml), every other one by a visitor.
  const API = "10.250.38.34";
  const selected = (
    entryPoint: string,
    host: string,
    path: string,
    client = entryPoint === "pdsinternal" ? API : VISITOR,
  ) =>
    routes.filter(
      (route) => route.entryPoints.includes(entryPoint) && route.match({ host, method: "GET", path, client }),
    );
  const chosen = (entryPoint: string, host: string) =>
    selected(entryPoint, host, "/").sort((a, b) => b.priority - a.priority)[0]?.service;
  expect(chosen("pdssecure", "ozone.staging.unset.ac")).toBe("ozone");
  expect(chosen("pdssecure", "groups.staging.unset.ac")).toBe("group-host-console");
  expect(
    selected("pdssecure", "groups.staging.unset.ac", "/xrpc/_health").sort((a, b) => b.priority - a.priority)[0]
      ?.service,
  ).toBe("group-host");
  expect(selected("pdssecure", "club.c.staging.unset.name", "/").map((r) => r.service)).toEqual(["group-host"]);
  expect(selected("websecure", "groups.staging.unset.ac", "/")).toEqual([]);
  expect(selected("websecure", "ozone.staging.unset.ac", "/")).toEqual([]);
  // A handle's own name answers the identity check and nothing else.
  const identity = "/.well-known/atproto-did";
  for (const host of ["tester.staging.unset.name", "tester.staging.unset.ac"]) {
    expect(selected("pdssecure", host, identity).map((r) => r.service)).toEqual(["pds"]);
    for (const path of ["/", "/oauth/authorize", "/xrpc/com.atproto.server.createSession"])
      expect(selected("pdssecure", host, path)).toEqual([]);
  }
  for (const tester of testers) {
    const host = `tester-${tester.slice("persona-".length)}.staging.unset.ac`;
    for (const path of ["/mcp", "/health"])
      expect(selected("pdssecure", host, path).sort((a, b) => b.priority - a.priority)[0]?.service).toBe(tester);
    for (const path of ["/", "/xrpc/com.atproto.server.createInviteCode", "/xrpc/com.atproto.server.createAccount"])
      expect(selected("pdssecure", host, path).sort((a, b) => b.priority - a.priority)[0]?.service).toBe(
        "noop@internal",
      );
    expect(selected("websecure", host, "/mcp")).toEqual([]);
  }
  // The old host remains routed; the predeployment DNS TXT bridge preserves its existing identity.
  expect(selected("pdsapex", "staging.unset.ac", "/").map((r) => r.service)).toEqual(["pds"]);
  // Its own name is answered only where the TLS name chose the listener, not by a Host header on a handle's connection.
  expect(selected("pdssecure", "staging.unset.ac", "/")).toEqual([]);
  for (const host of ["staging.unset.ac", "tester.staging.unset.name"])
    for (const path of [
      "/xrpc/com.atproto.admin.deleteAccount",
      "/xrpc/com.atproto.admin.updateAccountPassword",
      "/xrpc/com.atproto.server.createInviteCode",
      "/xrpc/com.atproto.server.createInviteCodes",
      "/xrpc/com.atproto.ADMIN.deleteAccount",
      "/xrpc/COM.ATPROTO.SERVER.CREATEINVITECODE",
    ])
      for (const entryPoint of ["pdssecure", "pdsapex", "pdsinternal"])
        expect(selected(entryPoint, host, path)).toEqual([]);
  expect(selected("pdsinternal", "staging.unset.ac", "/xrpc/com.atproto.repo.getRecord").map((r) => r.service)).toEqual(
    ["pds"],
  );
  // It has no password limit, so it answers no other network Traefik joins.
  for (const client of ["10.250.38.18", "10.250.38.50", "172.21.0.2", VISITOR])
    expect(selected("pdsinternal", "staging.unset.ac", "/xrpc/com.atproto.repo.getRecord", client)).toEqual([]);
  expect(selected("pdsinternal", "ozone.staging.unset.ac", "/")).toEqual([]);
  expect(selected("pdsinternal", "groups.staging.unset.ac", "/")).toEqual([]);
  expect(selected("pdsinternal", "staging.unset.sh", "/")).toEqual([]);
  expect(selected("pdsinternal", "tester.staging.unset.name", "/")).toEqual([]);
  expect(selected("pdsapex", "staging.unset.ac", "/xrpc/com.atproto.server.createAccount")).toHaveLength(1);
  expect(selected("websecure", "tester.staging.unset.name", "/")).toEqual([]);
  expect(selected("websecure", "tester.staging.unset.ac", "/")).toEqual([]);
  expect(selected("pdssecure", "tester.staging.unset.name.attacker.example", "/")).toEqual([]);
  expect(selected("websecure", "staging.unset.ac", "/")).toEqual([]);
  expect(selected("pdssecure", "staging.unset.sh", "/")).toEqual([]);
  expect(selected("pdssecure", "staging.unset.cc", "/")).toEqual([]);
  expect(selected("pdssecure", "staging.unset.cc", "/_matrix/client/v3/sync")).toEqual([]);
});

// deploy/environments/staging/traefik/README.md, "Limit requests per client address".
test("staging trusts forwarded addresses only where Pangolin writes them, and limits the sign-in pages by them", async () => {
  const compose = (await parse("deploy/environments/staging/compose.coolify.yaml")) as {
    services: Record<string, { command?: string[] }>;
  };
  const command = compose.services.traefik?.command ?? [];
  expect(command.filter((arg) => arg.includes("forwardedheaders"))).toEqual([
    "--entrypoints.websecure.forwardedheaders.trustedips=172.21.0.0/16",
    "--entrypoints.pdsapex.forwardedheaders.trustedips=127.0.0.1/32",
  ]);
  const web = (await parse("deploy/environments/staging/traefik/web.yaml")) as Dynamic;
  const routers = Object.entries(web.http?.routers ?? {}).map(([name, router]) => ({
    name,
    middlewares: router.middlewares,
    priority: String(router.rule).length,
    match: matcher(String(router.rule)),
  }));
  const chosen = (path: string) =>
    routers
      .filter((r) => r.match({ host: "staging.unset.sh", method: "POST", path }))
      .sort((a, b) => b.priority - a.priority)[0]?.middlewares;
  for (const path of ["/login", "/login/continue"])
    expect(chosen(path)).toEqual(["request-id-page", "login-per-address", "compress"]);
  for (const path of ["/", "/loginx", "/auth/callback", "/settings/security"])
    expect(chosen(path) ?? []).not.toContain("login-per-address");
  expect(web.http?.middlewares?.["login-per-address"]?.rateLimit?.sourceCriterion?.ipStrategy?.depth).toBe(1);
});
