// The composition root: it refuses to start while Better Auth's telemetry variables are set, whatever else is
// configured (better-auth.ts TELEMETRY_VARIABLES), and with its required configuration on real Postgres, OpenFGA and
// Valkey it starts, answers its probe and exits cleanly on SIGTERM. The processes that use Postgres refuse to start
// on a database that lacks one of their migrations. Fails, never skips, without those services.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployedGraceMs } from "@unset-sh/server-kit/test-grace";
import { STOP_WITHIN_MS } from "./libs/atproto/oauth/renewals.ts";
import { TELEMETRY_VARIABLES } from "./libs/auth/index.ts";
import { createSpaceNotify } from "./shared/ingestion/space-notify.ts";
import { type Did, parseDid } from "./shared/identity/index.ts";
import { startTestMembers } from "./libs/auth/test-members.ts";
import { startTestPostgres, type TestPostgres } from "./libs/postgres/test-database.ts";
import { clientOf } from "./libs/valkey/client.ts";
import { Relay } from "./libs/valkey/test-relay.ts";

const apiDir = `${import.meta.dir}/..`;

const started: Bun.Subprocess[] = [];
/** `child`, which ends with its test, also when the test failed before it stopped it. */
const stoppedAfter = <C extends Bun.Subprocess>(child: C): C => {
  started.push(child);
  return child;
};
afterEach(async () => {
  for (const child of started.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
});

// The indexer names no time of its own, so it has server-kit's nine seconds.
test.each([
  ["api", STOP_WITHIN_MS],
  ["indexer", 9_000],
])("%s's container waits for longer than a stop may take", async (service, takes) => {
  expect(await deployedGraceMs(service)).toBeGreaterThan(takes);
});

describe("boot", () => {
  test.each(TELEMETRY_VARIABLES)("refuses_to_start_with_%s_set", async (name) => {
    const child = stoppedAfter(
      Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: { PATH: process.env.PATH ?? "", [name]: "1" },
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(78);
    expect(stderr).toContain(`"key":"${name}"`);
  });
});

const fgaUrl = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const fgaKey = process.env.FGA_KEY ?? "local-only-openfga-key";
const valkeyUrl = process.env.VALKEY_URL;
const valkeyPassword = process.env.VALKEY_PASSWORD;

const freePort = (): number => {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
};

let postgres: TestPostgres;
let secrets: string;
let env: Record<string, string>;
let probePort: number;
let indexerEnv: Record<string, string>;

const secretFile = async (name: string, value: string): Promise<string> => {
  const path = join(secrets, name);
  await Bun.write(path, value);
  return path;
};

const fgaStore = async (): Promise<{ storeId: string; modelId: string }> => {
  const made = await fetch(`${fgaUrl}/stores`, {
    method: "POST",
    headers: { authorization: `Bearer ${fgaKey}`, "content-type": "application/json" },
    body: JSON.stringify({ name: `boot-${crypto.randomUUID()}` }),
  });
  if (!made.ok) throw new Error(`OpenFGA store not created: ${made.status}`);
  const { id: storeId } = (await made.json()) as { id: string };
  const writer = Bun.spawn(["bun", "src/openfga/write-model.ts"], {
    cwd: `${apiDir}/../../packages/authz`,
    env: { PATH: process.env.PATH ?? "", FGA_URL: fgaUrl, FGA_KEY: fgaKey, FGA_STORE_ID: storeId },
    stdout: "pipe",
    stderr: "inherit",
  });
  const [code, out] = await Promise.all([writer.exited, new Response(writer.stdout).text()]);
  if (code !== 0) throw new Error(`OpenFGA model not written: exit ${code}`);
  return { storeId, modelId: out.trim() };
};

/** A model in the same store with one relation the API's own does not have, as after a change of the model. */
const anotherModel = async (): Promise<string> => {
  const models = `${fgaUrl}/stores/${env.OPENFGA_STORE_ID}/authorization-models`;
  const headers = { authorization: `Bearer ${fgaKey}`, "content-type": "application/json" };
  const read = await fetch(`${models}/${env.OPENFGA_MODEL_ID}`, { headers });
  const { authorization_model: own } = (await read.json()) as {
    authorization_model: {
      schema_version: string;
      type_definitions: {
        type: string;
        relations: Record<string, object>;
        metadata: { relations: Record<string, object> };
      }[];
    };
  };
  const installation = own.type_definitions.find(({ type }) => type === "installation");
  if (installation === undefined) throw new Error("the model has no installation");
  installation.relations.granted_more = { this: {} };
  installation.metadata.relations.granted_more = { directly_related_user_types: [{ type: "member" }] };
  const written = await fetch(models, {
    method: "POST",
    headers,
    body: JSON.stringify({ schema_version: own.schema_version, type_definitions: own.type_definitions }),
  });
  if (!written.ok) throw new Error(`OpenFGA model not written: ${written.status}`);
  return ((await written.json()) as { authorization_model_id: string }).authorization_model_id;
};

beforeAll(async () => {
  if (valkeyUrl === undefined || valkeyPassword === undefined) {
    throw new Error("The boot test needs VALKEY_URL and VALKEY_PASSWORD for a Valkey.");
  }
  postgres = await startTestPostgres();
  secrets = await mkdtemp(join(tmpdir(), "api-boot-"));
  const database = await postgres.migratedDatabase();
  const backend = await postgres.connectionAs(database, "backend");
  const auth = await postgres.connectionAs(database, "backend_auth");
  const { storeId, modelId } = await fgaStore();
  probePort = freePort();
  env = {
    PATH: process.env.PATH ?? "",
    UNSET_ENV: "test",
    UNSET_SERVICE: "backend",
    UNSET_COMMIT: "1".repeat(40),
    LISTEN_PORT: String(freePort()),
    PROBE_PORT: String(probePort),
    WEB_ORIGIN: "http://127.0.0.1:5173",
    PG_HOST: backend.hostname,
    PG_PORT: String(backend.port),
    PG_DATABASE: database,
    PG_USER: backend.username,
    PG_PASSWORD_FILE: await secretFile("pg-password", backend.password),
    PG_AUTH_USER: auth.username,
    PG_AUTH_PASSWORD_FILE: await secretFile("pg-auth-password", auth.password),
    PG_POOL_MAX: "2",
    PG_SSLMODE: "disable",
    OPENFGA_URL: fgaUrl,
    OPENFGA_STORE_ID: storeId,
    OPENFGA_MODEL_ID: modelId,
    OPENFGA_KEY_FILE: await secretFile("openfga-key", fgaKey),
    BETTER_AUTH_SECRETS_FILE: await secretFile("better-auth-secrets", `1:${"s".repeat(48)}`),
    SEAL_KEYRING_FILE: await secretFile(
      "seal-keyring",
      JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }),
    ),
    VALKEY_URL: valkeyUrl,
    VALKEY_PASSWORD_FILE: await secretFile("valkey-password", valkeyPassword),
    VALKEY_QUEUE_URL: valkeyUrl,
    VALKEY_QUEUE_PASSWORD_FILE: await secretFile("valkey-queue-password", valkeyPassword),
    IMAGE_WORKER_URL: "http://127.0.0.1:9",
  };
  const indexer = await postgres.connectionAs(database, "indexer");
  indexerEnv = {
    PATH: process.env.PATH ?? "",
    UNSET_ENV: "test",
    UNSET_SERVICE: "indexer",
    LISTEN_PORT: String(freePort()),
    UNSET_COMMIT: "1".repeat(40),
    PROBE_PORT: String(freePort()),
    PG_HOST: indexer.hostname,
    PG_PORT: String(indexer.port),
    PG_USER: indexer.username,
    PG_PASSWORD_FILE: await secretFile("pg-indexer-password", indexer.password),
    PG_SSLMODE: "disable",
    TAP_URL: "http://127.0.0.1:9",
    TAP_ADMIN_PASSWORD_FILE: await secretFile("tap-admin-password", "0".repeat(64)),
  };
});

afterAll(async () => {
  await postgres?.stop();
  if (secrets !== undefined) await rm(secrets, { recursive: true, force: true });
});

/** A signed-in member's bearer token. Their grant is not a real one, so no job may try it before the test has asked. */
const signedIn = async (did: Did): Promise<string> => {
  const database = env.PG_DATABASE ?? "";
  const members = await startTestMembers(postgres, database, env.WEB_ORIGIN ?? "");
  const token = await members.signIn(did);
  await members.close();
  await postgres.sql(
    database,
    `INSERT INTO app.graph_due (did, due_at) VALUES ('${did}', now() + interval '1 hour');
     INSERT INTO appview.page_change (did, due_at) VALUES ('${did}', now() + interval '1 hour')`,
  );
  return token;
};

/** The first status its probe answers, ready or not. */
const answerWithin = async (child: Bun.Subprocess, ms: number, port: number): Promise<number | undefined> => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline && child.exitCode === null) {
    const status = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.status,
      () => undefined,
    );
    if (status !== undefined) return status;
    await Bun.sleep(250);
  }
  return undefined;
};

const healthWithin = async (child: Bun.Subprocess, ms: number, port = probePort): Promise<number | undefined> => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline && child.exitCode === null) {
    const status = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.status,
      () => undefined,
    );
    if (status === 200) return status;
    await Bun.sleep(250);
  }
  return undefined;
};

describe("boot with its services", () => {
  test("starts, answers its probe within 30 s, and exits 0 on SIGTERM", async () => {
    const child = stoppedAfter(Bun.spawn(["bun", "src/main.ts"], { cwd: apiDir, env, stdout: "pipe", stderr: "pipe" }));
    const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const health = await healthWithin(child, 30_000);
    child.kill("SIGTERM");
    const code = await Promise.race([
      child.exited,
      Bun.sleep(15_000).then(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
        return child.exited;
      }),
    ]);
    const logs = health === 200 && code === 0 ? "" : (await output).join("\n");
    expect({ health, code, logs }).toEqual({ health: 200, code: 0, logs: "" });
  }, 60_000);

  test("deletes expired sign-in state and leases unused for an hour at each start, by jobs whose failures its health answer counts, and has each other sweep on the schedule", async () => {
    const database = await postgres.migratedDatabase();
    // A Valkey database of its own: another boot on the same queue would do this one's job in its own Postgres.
    const own = { ...env, PG_DATABASE: database, VALKEY_QUEUE_URL: `${valkeyUrl}/7` };
    const states = () => postgres.sql(database, "SELECT string_agg(key, ',' ORDER BY key) FROM app.oauth_state");
    const leases = () => postgres.sql(database, "SELECT string_agg(key, ',' ORDER BY key) FROM app.work_lease");
    const queue = clientOf({ url: own.VALKEY_QUEUE_URL, password: valkeyPassword as string, timeoutMs: 1_000 });
    const sweeps = ["evidence", "notifications", "erasures", "abandoned-sign-ups", "agent-tokens", "sessions"];
    /** When the queue has each sweep run, null for one it has no schedule of. */
    const patterns = async () =>
      Object.fromEntries(
        await Promise.all(
          sweeps.map(async (sweep) => [sweep, await queue.send("HGET", [`bull:${sweep}:repeat:all`, "pattern"])]),
        ),
      ) as Record<string, string | null>;
    for (const start of ["first", "second"]) {
      await postgres.sql(
        database,
        `INSERT INTO app.oauth_state (key, sealed, expires_at) VALUES
          ('${start}-expired', 's1.k1.AAAA', now() - interval '1 second'), ('${start}-live', 's1.k1.AAAA', now() + interval '1 hour')`,
      );
      await postgres.sql(
        database,
        `INSERT INTO app.work_lease (namespace, key, holder, expires_at) VALUES
          (1, '${start}-old', gen_random_uuid(), now() - interval '61 minutes'),
          (1, '${start}-recent', gen_random_uuid(), now() - interval '10 minutes')`,
      );
      const [listen, probe, calls] = [freePort(), freePort(), freePort()];
      const child = stoppedAfter(
        Bun.spawn(["bun", "src/main.ts"], {
          cwd: apiDir,
          env: {
            ...own,
            LISTEN_PORT: String(listen),
            PROBE_PORT: String(probe),
            PLUGIN_CALLS_PORT: String(calls),
          },
          stdout: "ignore",
          stderr: "ignore",
          // Ends it when an expectation below fails first.
          timeout: 60_000,
        }),
      );
      expect(await healthWithin(child, 30_000, probe)).toBe(200);
      const deadline = performance.now() + 15_000;
      while ((await states()).includes("expired") && performance.now() < deadline) await Bun.sleep(100);
      expect(await states()).not.toContain("expired");
      while ((await leases()).includes("old") && performance.now() < deadline) await Bun.sleep(100);
      expect(await leases()).not.toContain("old");
      const health = await fetch(`http://127.0.0.1:${probe}/health`);
      expect(await health.json()).toEqual({
        status: "ok",
        queueAway: 0,
        jobsExhausted: 0,
        pagesStuck: 0,
        pagesOldestS: 0,
        graphOldestS: 0,
        grantsOverdue: 0,
      });
      while (performance.now() < deadline && Object.values(await patterns()).includes(null)) await Bun.sleep(100);
      expect(await patterns()).toEqual({
        evidence: "0 * * * *",
        notifications: "0 * * * *",
        erasures: "*/5 * * * *",
        "abandoned-sign-ups": "0 * * * *",
        "agent-tokens": "0 * * * *",
        sessions: "0 * * * *",
      });
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
    }
    expect(await states()).toBe("first-live,second-live");
    expect(await leases()).toBe("first-recent,second-recent");
    queue.close();
  }, 90_000);

  test.each([
    ["Postgres decides unless told otherwise", {}, 200],
    ["OpenFGA decides again when asked to", { AUTHZ_MODE: "openfga" }, 403],
  ])(
    "%s",
    async (what, mode, status) => {
      const did = parseDid(`did:plc:${(status === 200 ? "d" : "e").repeat(24)}`) as Did;
      // Whose account this is, only Postgres was told.
      const token = await signedIn(did);
      const [listen, probe, calls] = [freePort(), freePort(), freePort()];
      const child = stoppedAfter(
        Bun.spawn(["bun", "src/main.ts"], {
          cwd: apiDir,
          env: {
            ...env,
            ...mode,
            LISTEN_PORT: String(listen),
            PROBE_PORT: String(probe),
            PLUGIN_CALLS_PORT: String(calls),
          },
          stdout: "ignore",
          stderr: "inherit",
          timeout: 60_000,
        }),
      );
      expect(await healthWithin(child, 30_000, probe)).toBe(200);
      const answer = await fetch(`http://127.0.0.1:${listen}/me/passkeys`, {
        headers: { authorization: `Bearer ${token}` },
      });
      child.kill("SIGTERM");
      expect({ what, status: answer.status, exit: await child.exited }).toEqual({
        what,
        status,
        exit: 0,
      });
    },
    60_000,
  );

  // OpenFGA decides with `compare` too: Postgres is only asked beside it, so there is nothing to serve by without it.
  test.each([
    ["postgres", { own: true, other: true, away: true }],
    ["compare", { own: true, other: false, away: false }],
    ["openfga", { own: true, other: false, away: false }],
  ])(
    "with AUTHZ_MODE=%s is ready by whoever decides, whether OpenFGA has its own model, another one or is away",
    async (mode, expected) => {
      const openfga = {
        own: {},
        other: { OPENFGA_MODEL_ID: await anotherModel() },
        away: { OPENFGA_URL: "http://127.0.0.1:9" },
      };
      const ready = async (settings: Record<string, string>) => {
        const [listen, probe, calls] = [freePort(), freePort(), freePort()];
        const child = Bun.spawn(["bun", "src/main.ts"], {
          cwd: apiDir,
          env: {
            ...env,
            ...settings,
            AUTHZ_MODE: mode,
            LISTEN_PORT: String(listen),
            PROBE_PORT: String(probe),
            PLUGIN_CALLS_PORT: String(calls),
          },
          stdout: "ignore",
          stderr: "ignore",
          timeout: 60_000,
        });
        // It runs and answers; what it answers then has to stay for a while to count as not ready.
        const answered = await answerWithin(child, 30_000, probe);
        const health = answered === 200 ? answered : await healthWithin(child, 3_000, probe);
        child.kill("SIGTERM");
        expect({ answered: typeof answered, exit: await child.exited }).toEqual({ answered: "number", exit: 0 });
        return health === 200;
      };
      const [own, other, away] = await Promise.all([ready(openfga.own), ready(openfga.other), ready(openfga.away)]);
      expect({ own, other, away }).toEqual(expected);
    },
    90_000,
  );

  test("serves members while the queue is away, also from its start, and its health answer shows the outage", async () => {
    const database = await postgres.migratedDatabase();
    const members = await startTestMembers(postgres, database, env.WEB_ORIGIN ?? "");
    const queue = new Relay(valkeyUrl as string);
    await queue.up();
    const queueUrl = `${queue.url}/8`;
    await queue.down();
    const [listen, probe, calls] = [freePort(), freePort(), freePort()];
    const child = stoppedAfter(
      Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: {
          ...env,
          PG_DATABASE: database,
          AUTHZ_MODE: "postgres",
          VALKEY_QUEUE_URL: queueUrl,
          LISTEN_PORT: String(listen),
          PROBE_PORT: String(probe),
          PLUGIN_CALLS_PORT: String(calls),
        },
        stdout: "ignore",
        stderr: "ignore",
        timeout: 60_000,
      }),
    );
    const ask = async (port: number, path: string, token = "") => {
      const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
    };
    /** What a deploy, a page of the member's settings and a count kept in the queue answer now. */
    const seen = async () => {
      // Another member each time: these have no real grant, and the first call that finds out ends their session.
      const did = parseDid(
        `did:plc:${crypto
          .randomUUID()
          .replaceAll(/[^a-z2-7]/g, "a")
          .slice(0, 24)}`,
      ) as Did;
      const token = await members.signIn(did);
      const [health, passkeys, trust] = [
        await ask(probe, "/health"),
        await ask(listen, "/me/passkeys", token),
        await ask(listen, "/me/trust", token),
      ];
      const today = trust.body.today as { follow: { used: number | null } } | undefined;
      return {
        health: health.status,
        queueAway: health.body.queueAway,
        passkeys: passkeys.status,
        followsToday: today?.follow.used,
      };
    };
    const outage = { health: 200, queueAway: 1, passkeys: 200, followsToday: null };
    const back = { health: 200, queueAway: 0, passkeys: 200, followsToday: 0 };
    const becomes = async (wanted: typeof outage | typeof back) => {
      const deadline = performance.now() + 15_000;
      while (!Bun.deepEquals(await seen(), wanted) && performance.now() < deadline) await Bun.sleep(200);
      expect(await seen()).toEqual(wanted);
    };
    try {
      expect(await healthWithin(child, 30_000, probe)).toBe(200);
      expect(await seen()).toEqual(outage);
      await queue.up();
      await becomes(back);
      queue.mode = "mute";
      expect(await seen()).toEqual(outage);
      queue.mode = "open";
      await becomes(back);
    } finally {
      child.kill("SIGTERM");
      await child.exited;
      await Promise.all([queue.down(), members.close()]);
    }
    expect(child.exitCode).toBe(0);
  }, 90_000);

  test("comparing the two that can decide, reports what it counted as it stops, naming nobody", async () => {
    const did = parseDid(`did:plc:${"c".repeat(24)}`) as Did;
    // OpenFGA was never told whose account this is, so it denies its owner what Postgres would allow.
    const token = await signedIn(did);
    // Its own ports: the other boot runs beside it.
    const [listen, probe, calls] = [freePort(), freePort(), freePort()];
    const child = stoppedAfter(
      Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: {
          ...env,
          AUTHZ_MODE: "compare",
          LISTEN_PORT: String(listen),
          PROBE_PORT: String(probe),
          PLUGIN_CALLS_PORT: String(calls),
        },
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(await healthWithin(child, 30_000, probe)).toBe(200);
    const answer = await fetch(`http://127.0.0.1:${listen}/me/passkeys`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(answer.status).toBe(403);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
    const lines = (await output).join("");
    for (const said of ["authz.compared", "authz.wider", "deny_allow"]) expect(lines).toContain(`"${said}"`);
    expect(lines).not.toContain(did);
  }, 60_000);

  test("a space host's word that an inbox changed has its owner visited, once", async () => {
    const database = await postgres.migratedDatabase();
    const key = "k".repeat(32);
    const space = `at:space/did:plc:${"i".repeat(24)}/sh.unset.space.inbox/self`;
    const token = createSpaceNotify(new Uint8Array(Buffer.from(key)), "http://unused").registration(space)?.token;
    const [listen, probe, calls] = [freePort(), freePort(), freePort()];
    const child = stoppedAfter(
      Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: {
          ...env,
          PG_DATABASE: database,
          VALKEY_QUEUE_URL: `${valkeyUrl}/6`,
          SPACE_NOTIFY_KEY_FILE: await secretFile("space-notify-key", key),
          LISTEN_PORT: String(listen),
          PROBE_PORT: String(probe),
          PLUGIN_CALLS_PORT: String(calls),
        },
        stdout: "pipe",
        stderr: "inherit",
        timeout: 60_000,
      }),
    );
    const output = new Response(child.stdout).text();
    expect(await healthWithin(child, 30_000, probe)).toBe(200);
    const tell = (body: object) =>
      fetch(`http://127.0.0.1:${listen}/xrpc/com.atproto.space.notifySpaceUpdate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ space, update: {}, ...body }),
      });
    const waiting = () => postgres.sql(database, "SELECT count(*) FROM app.graph_due");
    expect((await tell({ token: "not-ours" })).status).toBe(403);
    expect(await waiting()).toBe("0");
    expect((await tell({ token })).status).toBe(200);
    const deadline = performance.now() + 10_000;
    while ((await waiting()) !== "0" && performance.now() < deadline) await Bun.sleep(20);
    const left = await waiting();
    child.kill("SIGTERM");
    expect({ left, exit: await child.exited }).toEqual({ left: "0", exit: 0 });
    expect((await output).match(/"graph\.sync_done"/g)).toHaveLength(1);
  }, 90_000);

  test.each([
    ["main.ts", () => env],
    ["indexer.ts", () => indexerEnv],
  ])(
    "%s without Postgres is not ready but alive, and serves again once it is back",
    async (entry, processEnv) => {
      const relay = new Relay(`redis://${env.PG_HOST}:${env.PG_PORT}`);
      await relay.up();
      const probe = freePort();
      const child = Bun.spawn(["bun", `src/${entry}`], {
        cwd: apiDir,
        env: {
          ...processEnv(),
          PG_DATABASE: env.PG_DATABASE ?? "",
          PG_PORT: new URL(relay.url).port,
          VALKEY_QUEUE_URL: `${valkeyUrl}/5`,
          LISTEN_PORT: String(freePort()),
          PROBE_PORT: String(probe),
          PLUGIN_CALLS_PORT: String(freePort()),
        },
        stdout: "ignore",
        stderr: "inherit",
        timeout: 60_000,
      });
      const ask = async (path: string) => (await fetch(`http://127.0.0.1:${probe}${path}`)).status;
      try {
        expect(await healthWithin(child, 30_000, probe)).toBe(200);
        await relay.down();
        expect({ ready: await ask("/health"), alive: await ask("/health/live") }).toEqual({ ready: 503, alive: 200 });
        await relay.up();
        expect(await healthWithin(child, 15_000, probe)).toBe(200);
        child.kill("SIGTERM");
        expect(await child.exited).toBe(0);
      } finally {
        child.kill("SIGKILL");
        await relay.down();
      }
    },
    90_000,
  );

  test("a request still arriving when the process stops is answered, and the job it asks for waits for the next", async () => {
    const database = await postgres.migratedDatabase();
    const key = "k".repeat(32);
    const did = `did:plc:${"j".repeat(24)}`;
    const space = `at:space/${did}/sh.unset.space.inbox/self`;
    const token = createSpaceNotify(new Uint8Array(Buffer.from(key)), "http://unused").registration(space)?.token;
    const start = async () => {
      const [listen, probe] = [freePort(), freePort()];
      const child = Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: {
          ...env,
          PG_DATABASE: database,
          VALKEY_QUEUE_URL: `${valkeyUrl}/4`,
          SPACE_NOTIFY_KEY_FILE: await secretFile("space-notify-key", key),
          LISTEN_PORT: String(listen),
          PROBE_PORT: String(probe),
          PLUGIN_CALLS_PORT: String(freePort()),
        },
        stdout: "ignore",
        stderr: "inherit",
        timeout: 60_000,
      });
      expect(await healthWithin(child, 30_000, probe)).toBe(200);
      return { child, listen };
    };
    const queue = clientOf({ url: `${valkeyUrl}/4`, password: valkeyPassword ?? "", timeoutMs: 2_000 });
    const waiting = () => postgres.sql(database, "SELECT count(*) FROM app.graph_due");
    const first = await start();
    const body = JSON.stringify({ space, update: {}, token });
    const answer = Promise.withResolvers<string>();
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: first.listen,
      socket: { data: (_, bytes) => answer.resolve(bytes.toString()), close: () => answer.resolve("cut off") },
    });
    socket.write(
      `POST /xrpc/com.atproto.space.notifySpaceUpdate HTTP/1.1\r\nhost: api\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\n\r\n${body.slice(0, 20)}`,
    );
    socket.flush();
    await Bun.sleep(300);
    first.child.kill("SIGTERM");
    // Its own jobs have ended by now.
    await Bun.sleep(1_000);
    expect(await queue.send("KEYS", [`*${did}*`])).toEqual([]);
    socket.write(body.slice(20));
    socket.flush();
    expect(await answer.promise).toStartWith("HTTP/1.1 200");
    expect(await first.child.exited).toBe(0);
    expect(await waiting()).toBe("1");
    expect(await queue.send("KEYS", [`*:de:${did}`])).toHaveLength(1);
    queue.close();
    const second = await start();
    const deadline = performance.now() + 10_000;
    while ((await waiting()) !== "0" && performance.now() < deadline) await Bun.sleep(20);
    expect(await waiting()).toBe("0");
    second.child.kill("SIGTERM");
    expect(await second.child.exited).toBe(0);
  }, 90_000);

  test("a job under way when the process stops is left to the next one", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(
      database,
      "INSERT INTO app.oauth_state (key, sealed, expires_at) VALUES ('old', 's1.k1.AAAA', now() - interval '1 second')",
    );
    const start = () =>
      Bun.spawn(["bun", "src/main.ts"], {
        cwd: apiDir,
        env: {
          ...env,
          PG_DATABASE: database,
          VALKEY_QUEUE_URL: `${valkeyUrl}/3`,
          LISTEN_PORT: String(freePort()),
          PROBE_PORT: String(freePort()),
          PLUGIN_CALLS_PORT: String(freePort()),
        },
        stdout: "ignore",
        stderr: "inherit",
        timeout: 60_000,
      });
    // The clean-up at the start waits for this row, for less long than it would wait before it gives up.
    const held = await postgres.connectAs(database, "backend");
    const row = Promise.withResolvers<void>();
    const locked = held.begin(async (tx) => {
      await tx`SELECT 1 FROM app.oauth_state FOR UPDATE`;
      await row.promise;
    });
    const waits = () =>
      postgres.sql(
        database,
        "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
    const first = start();
    const deadline = performance.now() + 30_000;
    while ((await waits()) === "0" && performance.now() < deadline) await Bun.sleep(20);
    first.kill("SIGTERM");
    expect(await first.exited).toBe(0);
    row.resolve();
    await locked;
    const left = () => postgres.sql(database, "SELECT count(*) FROM app.oauth_state");
    const after = await left();
    const second = start();
    while ((await left()) !== "0" && performance.now() < deadline + 30_000) await Bun.sleep(50);
    second.kill("SIGTERM");
    expect({ after, left: await left(), exit: await second.exited }).toEqual({ after: "1", left: "0", exit: 0 });
  }, 90_000);

  test.each([
    ["main.ts", () => env],
    ["indexer.ts", () => indexerEnv],
  ])(
    "%s exits 1 on a database missing a migration",
    async (entry, processEnv) => {
      const database = await postgres.migratedDatabase();
      const ledger = "drizzle.__drizzle_migrations";
      await postgres.sql(database, `DELETE FROM ${ledger} WHERE name = (SELECT max(name) FROM ${ledger})`);
      const child = stoppedAfter(
        Bun.spawn(["bun", `src/${entry}`], {
          cwd: apiDir,
          env: { ...processEnv(), PG_DATABASE: database },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 20_000,
        }),
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(code).toBe(1);
      expect(stdout + stderr).toContain(`"event":"database.schema_refused","reason":"behind","count":1`);
    },
    60_000,
  );
});
