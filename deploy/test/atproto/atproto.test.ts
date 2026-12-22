// Black-box checks of staging's PDS and Tap (compose.yaml here takes them from staging's flattened file), with Docker
// and synthetic accounts: the PDS writes with SQLite's full synchronous mode, Tap answers nobody without its admin
// password, neither is reachable from a network it does not serve, the indexer still reads Tap, and no acknowledged
// record is lost when either is killed. A killed container keeps the kernel's page cache, so this does not show what
// a power cut would do; the synchronous mode is the evidence for that. HEALTH_STACK=1 turns it on.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.HEALTH_STACK !== "1")
  throw new Error("atproto.test.ts needs Docker: set HEALTH_STACK=1 (deploy/test/atproto/compose.yaml)");

const COMPOSE = ["docker", "compose", "-f", join(import.meta.dir, "compose.yaml")];
const COLLECTION = "sh.unset.graph.follow";
const FULL = 2; // https://sqlite.org/pragma.html#pragma_synchronous
const secrets = mkdtempSync(join(tmpdir(), "unset-atproto-"));
// `extends` reads all of staging's file, so each setting it requires needs some value, used here or not.
const staging = await Bun.file(join(import.meta.dir, "../../environments/staging/compose.coolify.yaml")).text();
const required = [...staging.matchAll(/\$\{([A-Z_]+):\?/g)].map(([, name]) => [name, "unused"]);
const env = {
  ...process.env,
  ...(Object.fromEntries(required) as Record<string, string>),
  ATPROTO_SECRETS_DIR: secrets,
  UNSET_COMMIT: "1".repeat(40),
};

const newSecret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const adminPassword = { pds: newSecret(), tap: newSecret() };
const accountPassword = newSecret();
const basic = (password: string) => `Basic ${btoa(`admin:${password}`)}`;

function run(command: readonly string[], stdin?: string): string {
  const done = Bun.spawnSync([...command], { env, stderr: "pipe", ...(stdin && { stdin: Buffer.from(stdin) }) });
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 6).join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}
const compose = (...args: string[]) => run([...COMPOSE, ...args]);
const container = (service: string) => compose("ps", "--all", "--quiet", service);
const inspect = (service: string, format: string) => run(["docker", "inspect", "--format", format, container(service)]);

async function until<T>(what: string, attempt: () => T | undefined, withinMs = 60_000): Promise<T> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    const found = attempt();
    if (found !== undefined) return found;
    await Bun.sleep(500);
  }
  throw new Error(`${what}: not within ${withinMs} ms`);
}
const healthy = (service: string) =>
  until(`${service} healthy`, () =>
    inspect(service, "{{if .State.Health}}{{.State.Health.Status}}{{end}}") === "healthy" ? true : undefined,
  );

type Place = "probe-index" | "probe-pds" | "probe-outside";
type Asked = { url: string; method?: string; headers?: Record<string, string>; body?: string };
type Answer = { status: number; body: string } | { unreachable: true };
/** Sends one request from inside a network. The request goes over stdin, so no password is on a command line. */
const ask = (from: Place, request: Asked): Answer =>
  JSON.parse(
    run(
      [
        ...COMPOSE,
        "exec",
        "-T",
        from,
        "bun",
        "-e",
        `const { url, ...init } = await Bun.stdin.json();
         const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) })
           .then(async (r) => ({ status: r.status, body: await r.text() }), () => ({ unreachable: true }));
         console.log(JSON.stringify(answer));`,
      ],
      JSON.stringify(request),
    ),
  ) as Answer;
const status = (from: Place, request: Asked) => {
  const answer = ask(from, request);
  return "status" in answer ? answer.status : "unreachable";
};

const json = { "content-type": "application/json" };
function xrpc<T>(method: string, body: unknown, authorization?: string): T {
  const answer = ask("probe-pds", {
    url: `http://pds:2583/xrpc/${method}`,
    method: "POST",
    headers: { ...json, ...(authorization && { authorization }) },
    body: JSON.stringify(body),
  });
  if (!("status" in answer) || answer.status !== 200) throw new Error(`${method}: ${JSON.stringify(answer)}`);
  return JSON.parse(answer.body) as T;
}

type Account = { did: string; accessJwt: string };
function newAccount(name: string): Account {
  const { code } = xrpc<{ code: string }>(
    "com.atproto.server.createInviteCode",
    { useCount: 1 },
    basic(adminPassword.pds),
  );
  return xrpc<Account>("com.atproto.server.createAccount", {
    handle: `${name}.staging.unset.name`,
    email: `${name}@example.com`,
    password: accountPassword,
    inviteCode: code,
  });
}

/** Writes records one after another until the PDS stops answering, printing each URI once the PDS acknowledged it. */
const WRITER = `const { url, authorization, repo, collection } = await Bun.stdin.json();
  for (;;) {
    const record = { $type: collection, subject: repo, createdAt: new Date().toISOString() };
    const answer = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify({ repo, collection, record }),
    }).then((r) => (r.ok ? r.json() : undefined), () => undefined);
    if (answer === undefined) break;
    console.log(answer.uri);
  }`;
function startWriter(account: Account) {
  const writer = Bun.spawn([...COMPOSE, "exec", "-T", "probe-pds", "bun", "-e", WRITER], {
    env,
    stdin: new Blob([
      JSON.stringify({
        url: "http://pds:2583/xrpc/com.atproto.repo.createRecord",
        authorization: `Bearer ${account.accessJwt}`,
        repo: account.did,
        collection: COLLECTION,
      }),
    ]),
    stdout: "pipe",
    stderr: "ignore",
  });
  const acknowledged: string[] = [];
  const finished = (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of writer.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      acknowledged.push(...lines);
    }
  })();
  return { acknowledged, finished };
}

function recordsOnPds({ did }: Account): string[] {
  const uris: string[] = [];
  let cursor = "";
  do {
    const answer = ask("probe-pds", {
      url: `http://pds:2583/xrpc/com.atproto.repo.listRecords?repo=${did}&collection=${COLLECTION}&limit=100${cursor}`,
    });
    if (!("status" in answer) || answer.status !== 200) throw new Error(`listRecords: ${JSON.stringify(answer)}`);
    const page = JSON.parse(answer.body) as { records: { uri: string }[]; cursor?: string };
    uris.push(...page.records.map(({ uri }) => uri));
    cursor = page.cursor === undefined ? "" : `&cursor=${page.cursor}`;
  } while (cursor !== "");
  return uris;
}
const psql = ["exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "unset", "-At", "-c"];
const recordsInIndex = ({ did }: Account): string[] =>
  compose(...psql, `SELECT 'at://' || did || '/' || collection || '/' || rkey FROM appview.record WHERE did = '${did}'`)
    .split("\n")
    .filter(Boolean);
const missing = (wanted: readonly string[], found: readonly string[]) => {
  const have = new Set(found);
  return wanted.filter((uri) => !have.has(uri));
};
const indexed = (account: Account, wanted: readonly string[]) =>
  until(
    "every acknowledged record in the index",
    () => (missing(wanted, recordsInIndex(account)).length === 0 ? true : undefined),
    120_000,
  );
const kill = (service: string) => run(["docker", "kill", "--signal", "KILL", container(service)]);

const sqliteMode = (step: "watch" | "read") =>
  run(["docker", "exec", "-i", container("pds"), "node", "--input-type=module-typescript", "-", step], SQLITE_MODE);
const SQLITE_MODE = await Bun.file(join(import.meta.dir, "sqlite-mode.ts")).text();

beforeAll(() => {
  const files = {
    "pds-admin-password": adminPassword.pds,
    "pds-jwt-secret": newSecret(),
    "pds-plc-rotation-key": newSecret(),
    "pg-backend-auth-password": newSecret(),
    "pg-backend-password": newSecret(),
    "pg-door-password": newSecret(),
    "pg-indexer-password": newSecret(),
    "pg-migrator-password": newSecret(),
    "tap-admin-password": adminPassword.tap,
  };
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(secrets, name), `${value}\n`);
    chmodSync(join(secrets, name), 0o644); // each container reads it as its own user
  }
  compose("up", "-d", "--wait", "--wait-timeout", "300");
}, 15 * 60_000);

afterAll(() => {
  Bun.spawnSync([...COMPOSE, "down", "--volumes", "--remove-orphans"], { env });
  rmSync(secrets, { recursive: true, force: true });
}, 120_000);

describe("the PDS", () => {
  test("holds every durable database open with synchronous=FULL while it writes", () => {
    run(["docker", "exec", container("pds"), "kill", "-USR1", "1"]);
    expect(sqliteMode("watch")).toBe("watching");
    const { did } = newAccount("modes");
    const modes = JSON.parse(sqliteMode("read")) as [string, number][];
    const of = (suffix: string) => new Set(modes.filter(([file]) => file.endsWith(suffix)).map(([, mode]) => mode));
    expect({
      account: of("/account.sqlite"),
      sequencer: of("/sequencer.sqlite"),
      member: of(`/${did}/store.sqlite`),
    }).toEqual({ account: new Set([FULL]), sequencer: new Set([FULL]), member: new Set([FULL]) });
  }, 60_000);

  test.each([
    ["no password", {}, 401],
    ["a wrong password", { authorization: basic("wrong-password-0123456789") }, 401],
    ["the admin password", { authorization: basic(adminPassword.pds) }, 200],
  ])("answers an administration call with %s: %#", (_, headers, expected) => {
    const request = {
      url: "http://pds:2583/xrpc/com.atproto.server.createInviteCode",
      method: "POST",
      headers: { ...json, ...headers },
      body: JSON.stringify({ useCount: 1 }),
    };
    expect(status("probe-pds", request)).toBe(expected);
  });

  test("keeps every record it acknowledged when it is killed while writing, and Tap delivers them", async () => {
    const account = newAccount("killed");
    const { acknowledged, finished } = startWriter(account);
    await until("50 acknowledged records", () => (acknowledged.length >= 50 ? true : undefined));
    kill("pds");
    await finished;
    compose("start", "pds");
    await healthy("pds");
    expect(missing(acknowledged, recordsOnPds(account))).toEqual([]);
    await indexed(account, acknowledged);
  }, 240_000);
});

describe("Tap", () => {
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const routes: [string, Asked][] = [
    ["GET /health", { url: "http://tap:2480/health" }],
    ["GET /channel", { url: "http://tap:2480/channel" }],
    ["GET /info", { url: `http://tap:2480/info/${did}` }],
    ["GET /stats/repo-count", { url: "http://tap:2480/stats/repo-count" }],
    ["POST /repos/add", { url: "http://tap:2480/repos/add", method: "POST", headers: json, body: '{"dids":[]}' }],
    ["POST /repos/remove", { url: "http://tap:2480/repos/remove", method: "POST", headers: json, body: '{"dids":[]}' }],
  ];
  const signed = (request: Asked, password: string): Asked => ({
    ...request,
    headers: { ...request.headers, authorization: basic(password) },
  });

  test.each(routes)("refuses %s without a password and with a wrong one", (_, request) => {
    expect(status("probe-index", request)).toBe(401);
    expect(status("probe-index", signed(request, "wrong-password-0123456789"))).toBe(401);
  });

  test("answers administration calls with the password", () => {
    const body = JSON.stringify({ dids: [newAccount("added").did] });
    const add = { url: "http://tap:2480/repos/add", method: "POST", headers: json, body };
    expect(status("probe-index", signed(add, adminPassword.tap))).toBe(200);
    const count = { url: "http://tap:2480/stats/repo-count" };
    expect(status("probe-index", signed(count, adminPassword.tap))).toBe(200);
  });

  test("is healthy only while it answers its password", () => {
    expect(inspect("tap", "{{if .State.Health}}{{.State.Health.Status}}{{end}}")).toBe("healthy");
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["short", "too-short"],
  ])(
    "does not start with a %s password",
    (_, value) => {
      const file = join(secrets, "refused");
      writeFileSync(file, value ?? "");
      const mount = value === undefined ? [] : ["-v", `${file}:/run/secrets/tap_admin_password:ro`];
      const entrypoint = JSON.parse(inspect("tap", "{{json .Config.Entrypoint}}")) as string[];
      const image = inspect("tap", "{{.Config.Image}}");
      const [program = "", ...args] = entrypoint;
      const started = Bun.spawnSync(
        ["docker", "run", "--rm", "--network", "none", "--tmpfs", "/data", ...mount].concat(
          "--entrypoint",
          program,
          image,
          ...args,
        ),
        { env, stderr: "pipe", timeout: 20_000 },
      );
      expect(started.exitCode).toBe(1);
      expect(started.stderr.toString()).toContain("tap_admin_password");
    },
    30_000,
  );

  test("keeps its repos, its password and every record when it is killed and restarted", async () => {
    const account = newAccount("resumed");
    const { acknowledged, finished } = startWriter(account);
    await until("20 acknowledged records", () => (acknowledged.length >= 20 ? true : undefined));
    kill("tap");
    await until("20 more while Tap is down", () => (acknowledged.length >= 40 ? true : undefined));
    kill("probe-pds");
    await finished;
    compose("start", "probe-pds", "tap");
    await healthy("tap");
    expect(status("probe-index", { url: "http://tap:2480/stats/repo-count" })).toBe(401);
    await indexed(account, acknowledged);
  }, 240_000);
});

describe("the indexer", () => {
  test("is healthy, so its channel to Tap is open with the password", async () => {
    await healthy("indexer");
  }, 90_000);
});

describe("exposure", () => {
  const url = { pds: "http://pds:2583/xrpc/_health", tap: "http://tap:2480/health" };
  /** The same request to each address the service holds, since a name does not resolve outside its networks. */
  const byAddress = (service: "pds" | "tap", from: Place) =>
    inspect(service, "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}")
      .split(" ")
      .filter(Boolean)
      .map((address) => status(from, { url: url[service].replace(service, address) }));
  const none = new Set<number | "unreachable">(["unreachable"]);

  test("neither publishes a port on the host", () => {
    expect(run(["docker", "port", container("pds")])).toBe("");
    expect(run(["docker", "port", container("tap")])).toBe("");
  });

  test("the PDS answers beside Traefik, not beside the indexer or elsewhere", () => {
    expect(status("probe-pds", { url: url.pds })).toBe(200);
    expect(new Set(byAddress("pds", "probe-index"))).toEqual(none);
    expect(new Set(byAddress("pds", "probe-outside"))).toEqual(none);
  }, 60_000);

  test("Tap answers beside the indexer, not beside Traefik and Ozone or elsewhere", () => {
    expect(status("probe-index", { url: url.tap })).not.toBe("unreachable");
    expect(new Set(byAddress("tap", "probe-pds"))).toEqual(none);
    expect(new Set(byAddress("tap", "probe-outside"))).toEqual(none);
  }, 60_000);
});

describe("the passwords", () => {
  test("appear in no log, container setting or command line", () => {
    status("probe-index", { url: "http://tap:2480/health", headers: { authorization: basic(adminPassword.tap) } });
    const seen = [
      compose("logs", "--no-color"),
      ...["pds", "tap", "indexer"].map((service) => run(["docker", "inspect", container(service)])),
      ...["pds", "tap", "indexer"].map((service) => run(["docker", "top", container(service)])),
    ].join("\n");
    const secret = Object.values(adminPassword).flatMap((value) => [value, btoa(`admin:${value}`)]);
    expect(secret.filter((value) => seen.includes(value))).toEqual([]);
  });
});
