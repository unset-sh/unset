// Black-box checks of staging's PDS and Tap (compose.yaml here takes them from staging's flattened file), with Docker
// and synthetic accounts: the PDS writes with SQLite's full synchronous mode, Tap answers nobody without its admin
// password, neither is reachable from a network it does not serve, the indexer still reads Tap, and no acknowledged
// record is lost when either is killed, but for a Tap that has not saved its place yet. A killed container keeps the
// kernel's page cache, so this does not show what a power cut would do; the synchronous mode is the evidence for that.
// HEALTH_STACK=1 turns it on.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.HEALTH_STACK !== "1")
  throw new Error("atproto.test.ts needs Docker: set HEALTH_STACK=1 (deploy/test/atproto/compose.yaml)");

// Named on every call: an inherited COMPOSE_PROJECT_NAME would otherwise choose whose volumes `down` removes.
const PROJECT = `unset-atproto-${crypto.randomUUID().slice(0, 8)}`;
const COMPOSE = ["docker", "compose", "-p", PROJECT, "-f", join(import.meta.dir, "compose.yaml")];
/** An image named by HEALTH_API_IMAGE is the one to test, so one that is missing is not built in its place. */
const given = process.env.HEALTH_API_IMAGE ? ["--no-build"] : [];
/** On each container started outside the project, so `docker ps --all --filter label=<this>` finds it. */
const LABEL = `sh.unset.test=${PROJECT}`;
const COLLECTION = "sh.unset.graph.follow";
const FULL = 2; // https://sqlite.org/pragma.html#pragma_synchronous
const secrets = mkdtempSync(join(tmpdir(), "unset-atproto-"));
const stack = await Bun.file(join(import.meta.dir, "compose.yaml")).text();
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
/** Asks Tap's administration API, as the indexer may. */
function tapSays<T>(path: string): T {
  const headers = { authorization: basic(adminPassword.tap) };
  const answer = ask("probe-index", { url: `http://tap:2480${path}`, headers });
  if (!("status" in answer) || answer.status !== 200)
    throw new Error(`Tap answered ${path}: ${JSON.stringify(answer)}`);
  return JSON.parse(answer.body) as T;
}
/** The newest revision of a repo as Tap has it and as the PDS has it. */
function revisions({ did }: Account) {
  const latest = ask("probe-pds", { url: `http://pds:2583/xrpc/com.atproto.sync.getLatestCommit?did=${did}` });
  if (!("status" in latest) || latest.status !== 200) throw new Error(`getLatestCommit: ${JSON.stringify(latest)}`);
  return { tap: tapSays<{ rev: string }>(`/info/${did}`).rev, pds: (JSON.parse(latest.body) as { rev: string }).rev };
}
/** How often each message is in the warnings and errors of Tap, or in what the indexer says of its channel. */
function said(service: "tap" | "indexer") {
  const times: Record<string, number> = {};
  for (const line of compose("logs", "--no-color", "--no-log-prefix", service).split("\n")) {
    const [, name] = (service === "tap" ? /"msg":"([^"]*)"/ : /"(index\.[a-z_]+)"/).exec(line) ?? [];
    if (name !== undefined) times[name] = (times[name] ?? 0) + 1;
  }
  return times;
}
/** How far the records of `account` came, in counts and states alone: no record, key or DID. */
function progress(account: Account, wanted: readonly string[]) {
  const [onPds, inIndex] = [recordsOnPds(account), recordsInIndex(account)];
  const { tap, pds } = revisions(account);
  const { state, records } = tapSays<{ state: string; records: number }>(`/info/${account.did}`);
  return {
    acknowledged: wanted.length,
    missingOnPds: missing(wanted, onPds).length,
    missingInIndex: missing(wanted, inIndex).length,
    tap: {
      state,
      records,
      atRevisionOfPds: tap === pds,
      // The sequence number of the last event the PDS sent since Tap started: 0 when it sent none.
      lastEvent: tapSays<{ firehose?: number }>("/stats/cursors").firehose,
      ...tapSays<object>("/stats/outbox-buffer"),
      ...tapSays<object>("/stats/resync-buffer"),
      said: said("tap"),
    },
    indexer: said("indexer"),
  };
}
const indexed = (account: Account, wanted: readonly string[], withinMs = 120_000) =>
  until(
    "every acknowledged record in the index",
    () => (missing(wanted, recordsInIndex(account)).length === 0 ? true : undefined),
    withinMs,
  ).catch((cause: unknown) => {
    throw new Error(`records are missing in the index: ${JSON.stringify(progress(account, wanted))}`, { cause });
  });
const kill = (service: string) => run(["docker", "kill", "--signal", "KILL", container(service)]);

function write(account: Account, count: number): string[] {
  return Array.from({ length: count }, () => {
    const record = { $type: COLLECTION, subject: account.did, createdAt: new Date().toISOString() };
    const body = { repo: account.did, collection: COLLECTION, record };
    return xrpc<{ uri: string }>("com.atproto.repo.createRecord", body, `Bearer ${account.accessJwt}`).uri;
  });
}

/**
 * The place in the PDS's events that Tap would go on from if it were killed now, or undefined when it has saved none
 * (indigo 4f47add4 cmd/tap/firehose.go `RunCursorSaver`, once a second after the first event). Only its database says so.
 */
function savedCursor(): number | undefined {
  const copy = mkdtempSync(join(tmpdir(), "unset-tap-"));
  try {
    run(["docker", "cp", `${container("tap")}:/data/.`, copy]);
    const db = new Database(join(copy, "tap.db"));
    try {
      return db.query<{ cursor: number }, []>("SELECT cursor FROM firehose_cursors").get()?.cursor;
    } finally {
      db.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
/** Takes everything from Tap that it keeps, while it is down, so that it starts as a new one. */
function emptyTap(): void {
  const options = ["--rm", "--label", LABEL, "--network", "none", "--volumes-from", container("tap")];
  const image = ["--entrypoint", "/bin/sh", inspect("tap", "{{.Config.Image}}")];
  run(["docker", "run", ...options, "--user", inspect("tap", "{{.Config.User}}"), ...image, "-c", "rm /data/tap.db*"]);
}

const sqliteMode = (step: "watch" | "read") =>
  run(["docker", "exec", "-i", container("pds"), "node", "--input-type=module-typescript", "-", step], SQLITE_MODE);
const SQLITE_MODE = await Bun.file(join(import.meta.dir, "sqlite-mode.ts")).text();

beforeAll(() => {
  const known: Record<string, string> = {
    "pds-admin-password": adminPassword.pds,
    "tap-admin-password": adminPassword.tap,
  };
  // Every secret the stack names, so one that staging's migrations or services come to need has a file here too.
  const files = [...stack.matchAll(/\$\{ATPROTO_SECRETS_DIR[^}]*\}\/([a-z0-9-]+)"/g)].map(([, name = ""]) => name);
  for (const name of files) {
    const value = known[name] ?? newSecret();
    // Tap's ends as a Windows editor saves it, so Tap, its health check and the indexer must read it alike.
    writeFileSync(join(secrets, name), `${value}${name === "tap-admin-password" ? "\r\n" : "\n"}`);
    chmodSync(join(secrets, name), 0o644); // each container reads it as its own user
  }
  compose("up", "-d", "--wait", "--wait-timeout", "300", ...given);
}, 15 * 60_000);

afterAll(() => {
  try {
    const left = run(["docker", "ps", "--all", "--quiet", "--filter", `label=${LABEL}`]);
    if (left !== "") run(["docker", "rm", "--force", ...left.split("\n")]);
  } finally {
    try {
      compose("down", "--volumes", "--remove-orphans");
    } finally {
      rmSync(secrets, { recursive: true, force: true });
    }
  }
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

  /** Staging's Tap by itself, with no network, reading `file` as its password; as the stack's Tap in all else. */
  const alone = (file: string | undefined, ...flags: string[]) => {
    const [program = "", ...args] = JSON.parse(inspect("tap", "{{json .Config.Entrypoint}}")) as string[];
    const mount = file === undefined ? [] : ["--volume", `${file}:/run/secrets/tap_admin_password:ro`];
    const user = inspect("tap", "{{.Config.User}}");
    return ["docker", "run", ...flags, "--label", LABEL, "--network", "none", "--user", user, "--read-only"].concat(
      ["--tmpfs", "/data:mode=1777", ...mount, "--entrypoint", program, inspect("tap", "{{.Config.Image}}")],
      args,
    );
  };
  const passwordFile = (name: string, content: string, mode = 0o644) => {
    const file = join(secrets, `alone-${name.replaceAll(" ", "-")}`);
    writeFileSync(file, content);
    chmodSync(file, mode);
    return file;
  };

  test.each([
    ["empty", ""],
    ["whitespace only", " ".repeat(64)],
    ["too short", adminPassword.tap.slice(1)],
    ["too long", `${adminPassword.tap}0`],
    ["not hexadecimal", `${adminPassword.tap.slice(1)}g`],
    ["two line ends", `${adminPassword.tap}\n\n`],
    ["two lines", `${adminPassword.tap}\n${adminPassword.tap}\n`],
  ])(
    "does not start with a password file that is %s",
    (name, content) => {
      const started = Bun.spawnSync(alone(passwordFile(name, content), "--rm"), { stderr: "pipe", timeout: 20_000 });
      expect(started.exitCode).toBe(1);
      expect(started.stderr.toString()).toContain("tap_admin_password must be 64 hexadecimal characters");
    },
    30_000,
  );

  test.each([
    ["missing", undefined],
    ["unreadable", 0o000],
  ])(
    "does not start with a password file that is %s",
    (name, mode) => {
      const file = mode === undefined ? undefined : passwordFile(name, adminPassword.tap, mode);
      const started = Bun.spawnSync(alone(file, "--rm"), { stderr: "pipe", timeout: 20_000 });
      expect(started.exitCode).toBe(1);
      expect(started.stderr.toString()).toContain("/run/secrets/tap_admin_password");
    },
    30_000,
  );

  test.each([
    ["no line end", ""],
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])(
    "starts, and its health check passes, with a password file that ends in %s",
    async (name, end) => {
      const id = run(alone(passwordFile(`ends ${name}`, `${adminPassword.tap}${end}`), "--detach"));
      const [, check = ""] = JSON.parse(inspect("tap", "{{json .Config.Healthcheck.Test}}")) as string[];
      await until("its health check", () =>
        Bun.spawnSync(["docker", "exec", id, "sh", "-c", check]).exitCode === 0 ? true : undefined,
      );
    },
    90_000,
  );

  test("keeps its repos, its password and every record when it is killed and restarted", async () => {
    const account = newAccount("resumed");
    const { acknowledged, finished } = startWriter(account);
    await until("20 acknowledged records", () => (acknowledged.length >= 20 ? true : undefined));
    // Without one it would go on from now, which the next test is about.
    await until("a cursor Tap saved", () => {
      // Held still meanwhile, or the copy could be of two moments.
      run(["docker", "pause", container("tap")]);
      try {
        return savedCursor();
      } finally {
        run(["docker", "unpause", container("tap")]);
      }
    });
    kill("tap");
    expect(inspect("tap", "{{.State.Running}}")).toBe("false");
    // Counted on the PDS, since the writer's output may lag: whatever is past this was written with Tap down.
    const before = recordsOnPds(account).length;
    await until("20 more while Tap is down", () => (acknowledged.length >= before + 20 ? true : undefined));
    expect(missing(acknowledged, recordsInIndex(account)).length).toBeGreaterThanOrEqual(20);
    kill("probe-pds");
    await finished;
    compose("start", "probe-pds", "tap");
    await healthy("tap");
    expect(status("probe-index", { url: "http://tap:2480/stats/repo-count" })).toBe(401);
    await indexed(account, acknowledged);
  }, 240_000);

  // Tap at 4f47add4 reads live events alone when it has no cursor (cmd/tap/firehose.go `GetCursor`), and leaves a repo it
  // has read as it is (cmd/tap/crawler.go `EnumerateNetwork`). When this fails because the records arrive, Tap has
  // changed, and what the guides and the API's comparison say of it can go.
  test("killed before its first live event, misses what is written meanwhile until the account's next write", async () => {
    const account = newAccount("uncursored");
    const kept = write(account, 3);
    await indexed(account, kept);
    run(["docker", "stop", container("tap")]);
    emptyTap();
    // The PDS looks for new events once a second at the latest, so the last ones are not live any more by then.
    await Bun.sleep(5_000);
    compose("start", "tap");
    await healthy("tap");
    const info = { url: `http://tap:2480/info/${account.did}`, headers: { authorization: basic(adminPassword.tap) } };
    await until("Tap has read the repo", () => {
      // It does not know the repo at first.
      const answer = ask("probe-index", info);
      return "status" in answer && answer.status === 200 && answer.body.includes('"state":"active"') ? true : undefined;
    });
    kill("tap");
    expect(savedCursor()).toBeUndefined();
    const missed = write(account, 3);
    await Bun.sleep(5_000);
    compose("start", "tap");
    await healthy("tap");
    await Bun.sleep(30_000);

    expect(missing(missed, recordsInIndex(account))).toEqual(missed);
    const behind = revisions(account);
    expect(behind.tap).not.toBe(behind.pds);
    await indexed(account, [...kept, ...missed, ...write(account, 1)]);
  }, 300_000);
});

describe("Tap's way out", () => {
  const INTERNAL = "10.250.39.106:8080";
  const OUTSIDE = "203.0.113.10:8080";
  /** Registers a made-up repo whose DID document names `endpoint` as its PDS, and has Tap read it. */
  const follow = (did: string, endpoint: string) => {
    const operation = {
      alsoKnownAs: ["at://pointed.staging.unset.name"],
      rotationKeys: [],
      // An example key from https://atproto.com/specs/cryptography.
      verificationMethods: { atproto: "did:key:zQ3shqwJEJyMBsBXCWyCBpUBMqxcon9oHB7mCvx4sSpMdLJwc" },
      services: { atproto_pds: { type: "AtprotoPersonalDataServer", endpoint } },
    };
    const register = `await fetch("http://127.0.0.1:2582/${did}", { method: "POST", body: await Bun.stdin.text() })`;
    run([...COMPOSE, "exec", "-T", "plc", "bun", "-e", register], JSON.stringify(operation));
    const headers = { ...json, authorization: basic(adminPassword.tap) };
    const body = JSON.stringify({ dids: [did] });
    expect(status("probe-index", { url: "http://tap:2480/repos/add", method: "POST", headers, body })).toBe(200);
  };
  const asked = () => compose("logs", "--no-color", "--no-log-prefix", "listener").split("\n").filter(Boolean);
  /** Tap has tried the repo and failed, which it says once the answer or the refusal is in. */
  const tried = (did: string) =>
    until("Tap's attempt at the repo", () =>
      compose("logs", "--no-color", "tap")
        .split("\n")
        .some((line) => line.includes(did) && line.includes("failed to get repo"))
        ? true
        : undefined,
    );

  test("does not ask an internal address that a DID document names", async () => {
    const did = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    follow(did, `http://${INTERNAL}`);
    await tried(did);
    expect(asked().filter((line) => line.includes(INTERNAL))).toEqual([]);
  }, 90_000);

  test("asks an outside server, and does not follow it to an internal address", async () => {
    const did = "did:plc:cccccccccccccccccccccccc";
    follow(did, `http://${OUTSIDE}`);
    await tried(did);
    expect(asked()).toContain(`asked ${OUTSIDE}/xrpc/com.atproto.sync.getRepo`);
    expect(asked().filter((line) => line.includes(INTERNAL))).toEqual([]);
  }, 90_000);
});

describe("Tap while its proxy is away", () => {
  const stop = (service: string) => run(["docker", "stop", container(service)]);
  const start = (service: string) => run(["docker", "start", container(service)]);
  /** Tap waits one minute after a first failure and two after the next (cmd/tap/resyncer.go `handleResyncError`). */
  const RETRIES = 6 * 60_000;

  test("catches up by itself after a minute without it, for a known account and a new one", async () => {
    const known = newAccount("away-known");
    const ofKnown = write(known, 1);
    await indexed(known, ofKnown);
    stop("smokescreen-tap");
    const added = newAccount("away-new");
    const ofAdded = write(added, 3);
    ofKnown.push(...write(known, 3));
    await Bun.sleep(60_000);
    ofAdded.push(...write(added, 1));
    ofKnown.push(...write(known, 1));
    expect(recordsInIndex(added)).toEqual([]);
    start("smokescreen-tap");
    await indexed(known, ofKnown);
    await indexed(added, ofAdded, RETRIES);
  }, 600_000);

  // Tap at 4f47add4 drops a commit when it cannot look up the account's key, and moves on (cmd/tap/firehose.go
  // `ProcessCommit`). It keeps a key for a day, but only in memory. Its later resync sends what was added or changed and
  // never a delete (cmd/tap/resyncer.go `doResync`). When this fails because more arrives, the guide's note can go.
  test("when it starts first, a new account catches up, and a known one only at its next write, without deletes", async () => {
    const known = newAccount("early-known");
    const [deleted = "", ...kept] = write(known, 2);
    await indexed(known, [deleted, ...kept]);
    stop("tap");
    stop("smokescreen-tap");
    const missed = write(known, 3);
    const gone = { repo: known.did, collection: COLLECTION, rkey: deleted.split("/").at(-1) };
    xrpc("com.atproto.repo.deleteRecord", gone, `Bearer ${known.accessJwt}`);
    const added = newAccount("early-new");
    const ofAdded = write(added, 3);
    start("tap");
    await healthy("tap");
    await Bun.sleep(15_000);
    start("smokescreen-tap");
    await indexed(added, ofAdded, RETRIES);
    await Bun.sleep(2 * 60_000); // Tap keeps a failed lookup for two minutes (cmd/tap/tap.go `NewCacheDirectory`)

    expect(missing(missed, recordsInIndex(known))).toEqual(missed);
    const behind = revisions(known);
    expect(behind.tap).not.toBe(behind.pds);

    await indexed(known, [...kept, ...missed, ...write(known, 1)]);
    await until("Tap at the PDS's revision", () => {
      const { tap, pds } = revisions(known);
      return tap === pds ? true : undefined;
    });
    expect(recordsOnPds(known)).not.toContain(deleted);
    expect(recordsInIndex(known)).toContain(deleted);
  }, 900_000);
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
