// One plugin's whole life, as members and an operator live it: approved, added, used, told of an event, switched off,
// exported, removed, and what it stored deleted. Hello from packages/plugins, with the wiring that ships, two copies of
// the API over one Postgres and Valkey, the real plugin runner, and two members who each have a PDS of their own.
//   bun run check:plugins
// It starts its own PDS containers and the runner, and removes them. It fails, not skips, without Docker, the Postgres
// PGHOST names and the Valkey VALKEY_URL names. Sign-in stands in: each member's session is made for the check, and
// their PDS takes a session of theirs where the API holds an OAuth grant.
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { createLogger } from "../shared/log/index.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { pluginSpacesOf } from "../modules/account/export.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { APPROVED_PLUGINS } from "../libs/plugin-bundle/index.ts";
import { startTestRunner, type TestRunner } from "../libs/plugin-sandbox/test-runner.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createStandings } from "../libs/postgres/authorizer.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { pluginOperator } from "../libs/postgres/test-plugin-operator.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createJobs, type Jobs } from "../libs/valkey/jobs.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { wirePlugins } from "./plugins.ts";
import type { Stores } from "./stores.ts";
import { until } from "./test-process.ts";
import { type Placed, realPorts, startTwoPds } from "./test-real-pds.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-life.check.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 2_000 };

type Approved = { readonly author: string; readonly name: string; readonly hash: string };
const listOf = async (root: string) => JSON.parse(await readFile(join(root, "approved.json"), "utf8")) as Approved[];
const [HELLO] = (await listOf(APPROVED_PLUGINS)).filter(({ name }) => name === "hello");
if (HELLO === undefined) throw new Error("Hello is not among the approved plugins");
const { author: AUTHOR, hash: HASH } = HELLO;
const { operations } = (await Bun.file(join(APPROVED_PLUGINS, "hello/manifest.json")).json()) as {
  operations: string[];
};
const KEY = `hello:${AUTHOR}`;
const CHANGED = "sh.unset.plugin.event.profileChanged";
const TOLD = "Your profile has changed.";

const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => void lines.push(line),
});
const valkey = clientOf(VALKEY);
const prefix = `plugin-life-${crypto.randomUUID()}`;

let postgres: TestPostgres;
let database: string;
let sessions: Awaited<ReturnType<typeof startTestMembers>>;
let servers: Awaited<ReturnType<typeof startTwoPds>>;
let runner: TestRunner;
let bucket: ReturnType<typeof startBucket>;
let placed: readonly [Placed, Placed];
const tokens = new Map<Did, string>();
const folders: string[] = [];
const copies: { readonly stop: () => Promise<void> }[] = [];
/** Where a job that a worker took waits before it does anything; it goes straight on otherwise. */
let taken: (() => Promise<void>) | undefined;
let jobsDone = 0;

/** What unset's own bucket still holds from before values were kept with the member, by path. */
const leftInBucket = new Map<string, string>();
/** The object's name has the DID encoded (libs/plugin-data), so a request's path has it encoded twice. */
const bucketPath = (did: Did) => `/plugin-data/hello/${encodeURIComponent(did)}.json`;
const startBucket = () =>
  Bun.serve({
    maxRequestBodySize: 64 * 1024,
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ url: asked, method }) => {
      const path = decodeURIComponent(new URL(asked).pathname);
      if (method === "DELETE") return new Response(null, { status: leftInBucket.delete(path) ? 204 : 404 });
      const found = method === "GET" ? leftInBucket.get(path) : undefined;
      return found === undefined
        ? new Response(null, { status: method === "GET" ? 404 : 500 })
        : new Response(found, { headers: { etag: '"left"' } });
    },
  });

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  sessions = await startTestMembers(postgres, database, WEB_ORIGIN);
  bucket = startBucket();
  [servers, runner] = await Promise.all([startTwoPds(), startTestRunner()]);
  placed = [await servers.owner.newMember(), await servers.reader.newMember()];
  for (const [at, { did }] of placed.entries()) {
    tokens.set(did, await sessions.signIn(did));
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
         ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"${at === 0 ? "Ada" : "Bo"}"}')`,
    );
  }
}, 180_000);
afterAll(async () => {
  for (const { stop } of copies) await stop();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
  const left = await runner?.stop();
  await wipeQueue(valkey, prefix);
  valkey.close();
  await bucket?.stop(true);
  await servers?.stop();
  await sessions?.close();
  await postgres?.stop();
  expect(left).toEqual({ exitCode: 0, left: "" });
}, 60_000);

/** One copy of the API, with the packages in `approvedPlugins` as its image's. */
async function copyOfApi(approvedPlugins = APPROVED_PLUGINS) {
  const [pool, ownStoreLockPool, lockPool] = await Promise.all([
    postgres.connectAs(database, "backend"),
    postgres.connectAs(database, "backend"),
    postgres.connectAs(database, "backend"),
  ]);
  const { pdsCall, identity } = realPorts(placed, servers.directory, pool);
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const queue = createJobs({ valkey: VALKEY, log, prefix });
  const jobs: Jobs = {
    ...queue,
    start: (job) =>
      queue.start({
        ...job,
        run: async (id, signal) => {
          await taken?.();
          await job.run(id, signal).finally(() => (jobsDone += 1));
        },
      }),
  };
  const notificationStore = createNotificationStore(pool);
  const stores = {
    config: {
      PLUGIN_SOURCE: "bundle",
      PLUGIN_VALUES: "space",
      PLUGIN_RUNNER_URL: runner.url,
      PLUGIN_STORE_URL: `http://127.0.0.1:${bucket.port}`,
      PLUGIN_DATA_ACCESS_KEY: new Secret("key"),
      PLUGIN_DATA_SECRET_KEY: new Secret("secret-key"),
    },
    log,
    guard: createNetGuard({ internalHosts: ["127.0.0.1"], allowLoopback: true, commit: "a".repeat(40) }),
    pool,
    pdsCall,
    ownStoreLockPool,
    lockPool,
    queueValkey: valkey,
    authorizer,
    publicPages: createPublicPages({ authorizer, standings: createStandings(pool, 2_000) }),
    publicProfiles: createPublicProfiles({
      fetch: loopbackFetch,
      identity,
      index: createAppviewIndex(pool),
      covers: () => true,
      narrowings: createPageNarrowings(pool),
    }),
    identity,
    memberUser: (did: Did) => Promise.resolve(asUser(did).userId),
    notificationStore,
  } as unknown as Stores;
  type Arguments = Parameters<typeof wirePlugins>;
  const plugins = wirePlugins(
    stores,
    {
      graph: { safety: () => Promise.resolve({ ok: true, value: { blocked: false } }) },
      notificationSettings: {
        wants: () => Promise.resolve(true),
        forget: () => Promise.resolve({ ok: true }),
      },
    } as unknown as Arguments[1],
    { clearPlaces: () => Promise.resolve({ ok: true }) } as unknown as Arguments[2],
    {} as Arguments[3],
    jobs,
    { asksForSpaces: true, approvedPlugins },
  );
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => sessions.sessions.current(headers) },
      authorizer,
      passkeys: { gate: () => Promise.resolve(null) },
      notifications: createNotifications(
        notificationStore,
        (headers) => sessions.sessions.viewer(headers),
        () => Promise.resolve({ status: "invalid" }),
        nothingHidden(pool),
      ),
      ...plugins.routes,
    }),
  );
  copies.push({
    stop: async () => {
      await plugins.pluginEventsRaised();
      await queue.stop();
    },
  });
  return {
    plugins,
    /** One member's call as web makes it: the answer's status, and its body or its error's code. */
    as: (did: Did) => async (method: string, path: string, body?: object) => {
      const response = await app.handle(
        new Request(`http://backend${path}`, {
          method,
          headers: {
            authorization: `Bearer ${tokens.get(did)}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      const said = (await response.json().catch(() => null)) as { code?: string } | null;
      return { status: response.status, body: said, code: said?.code };
    },
    /** What saving the member's profile raises. */
    profileSaved: async (did: Did) => {
      plugins.raisePluginEvent(did, CHANGED, new Date());
      await plugins.pluginEventsRaised();
    },
    /** What the member's data export holds of plugins. */
    exported: async (did: Did) => ({
      installed: (await plugins.storedValues.held(did)).map((held) => [
        held.name,
        held.installed?.enabled,
        held.values,
      ]),
      spaces: await pluginSpacesOf((who) => plugins.spaceValues?.kept(who) ?? Promise.reject(new Error("off")), did),
    }),
  };
}

/** The operator's command, as it is typed. */
const operator = async (to: "on" | "off", id = HASH, list?: string) => {
  const words = [to, AUTHOR, "hello", ...(to === "on" ? [id] : [])];
  const { exit, says } = await pluginOperator(database)(words, list);
  return exit === 0 ? to : says;
};

/** An image whose Hello has other bytes under the same version, listed with the id `listedAs` gives. */
async function otherImage(listedAs: (real: string) => string) {
  const root = await mkdtemp(join(tmpdir(), "plugin-life-"));
  folders.push(root);
  await cp(join(APPROVED_PLUGINS, "hello"), join(root, "hello"), {
    recursive: true,
    filter: (path) => !path.includes("node_modules"),
  });
  const backend = join(root, "hello/backend.js");
  await writeFile(backend, (await readFile(backend, "utf8")).replace("Hello, ", "Good day, "));
  const sha = async (file: string) =>
    new Bun.CryptoHasher("sha256").update(await readFile(join(root, "hello", file))).digest("hex");
  const files = {
    "backend.js": await sha("backend.js"),
    "manifest.json": await sha("manifest.json"),
    "ui.html": await sha("ui.html"),
  };
  const real = new Bun.CryptoHasher("sha256").update(JSON.stringify({ files })).digest("hex");
  const list = (await listOf(APPROVED_PLUGINS)).map((entry) => ({ ...entry, hash: listedAs(real) }));
  await writeFile(join(root, "approved.json"), JSON.stringify(list));
  return { root, id: real };
}

test("Hello is approved, added, used, told, switched off, exported, removed and forgotten", async () => {
  const [ada, bo] = [placed[0].did, placed[1].did];
  const [one, other] = [await copyOfApi(), await copyOfApi()];
  const [asAda, asAdaElsewhere, asBo] = [one.as(ada), other.as(ada), one.as(bo)];
  const install = { operations, author: AUTHOR };
  /** What the plugin's page was opened with. */
  const openedBy = async (as: typeof asAda) =>
    ((await as("GET", "/me/plugins")).body as { data: { installation?: { opened: string } }[] }).data[0]?.installation
      ?.opened ?? "none";
  const greet = async (as: typeof asAda) =>
    as("POST", "/me/plugins/hello/invoke", { input: {}, opened: await openedBy(as) });
  const greeted = (times: number, name = "Ada", hello = "Hello") => ({
    status: 200,
    body: { ok: true, value: { greeting: `${hello}, ${name}!`, times } },
  });
  const notices = async () => {
    const { body } = await asAda("GET", "/me/notifications");
    return (body as { data: { text: string }[] }).data.filter(({ text }) => text === TOLD).length;
  };
  const stored = async (as: typeof asAda) =>
    ((await as("GET", "/me/plugin-data")).body as { data?: { key: string }[] }).data?.map(({ key }) => key);

  // Nobody approved it: it is shown as switched off, and cannot be added.
  expect((await asAda("GET", "/me/plugins")).body).toMatchObject({ data: [{ name: "hello", switchedOff: true }] });
  expect(await asAda("PUT", "/me/plugins/hello", install)).toMatchObject({ status: 409, code: "switched_off" });
  expect(await operator("on", "f".repeat(64))).toContain("not approved");
  expect(await operator("on")).toBe("on");

  // Added, with what it asks for; its page, its option and its value work, in both copies.
  for (const as of [asAda, asBo]) expect((await as("PUT", "/me/plugins/hello", install)).status).toBe(204);
  expect((await asAda("GET", "/me/plugins/hello/ui")).status).toBe(200);
  const page = await openedBy(asAda);
  expect(await greet(asAda)).toMatchObject(greeted(1));
  expect(await greet(asAdaElsewhere)).toMatchObject(greeted(2));
  expect(await greet(asBo)).toMatchObject(greeted(1, "Bo"));

  // A value left in unset's bucket from before is not moved and the plugin does not see it, but the export has it.
  for (const did of [ada, bo]) leftInBucket.set(bucketPath(did), JSON.stringify({ greetings: { times: 40 } }));
  expect(await greet(asBo)).toMatchObject(greeted(2, "Bo"));
  expect((await one.exported(ada)).installed).toEqual([["hello", true, { greetings: { times: 40 } }]]);

  // An event reaches it through the queue, and its option decides what it does.
  await one.profileSaved(ada);
  await until(() => jobsDone === 1);
  expect(await notices()).toBe(0);
  const { version } = (await asAda("GET", "/me/plugins/hello/settings")).body as unknown as { version: string };
  const saved = await asAda("PUT", "/me/plugins/hello/settings", { version, values: { tell: true } });
  expect(saved.status).toBe(204);
  await one.profileSaved(ada);
  await until(() => jobsDone === 2);
  expect(await notices()).toBe(1);

  // A job from before a change does nothing, though a worker already had it when the change was made.
  const stale = async (change: () => Promise<void>) => {
    const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    taken = () => (reached.resolve(), go.promise);
    const before = jobsDone;
    await one.profileSaved(ada);
    await reached.promise;
    await change();
    taken = undefined;
    go.resolve();
    await until(() => jobsDone === before + 1);
  };
  await stale(async () => {
    expect((await asAda("DELETE", "/me/plugins/hello")).status).toBe(204);
    // What was left in unset's bucket goes with the plugin, and only that member's.
    expect([...leftInBucket.keys()]).toEqual([bucketPath(bo)]);
    expect(await asAda("PUT", "/me/plugins/hello", install)).toMatchObject({ code: "values_kept" });
    expect((await asAda("PUT", "/me/plugins/hello", { ...install, kept: "use" })).status).toBe(204);
  });
  await stale(async () => {
    expect([await operator("off"), await operator("on")]).toEqual(["off", "on"]);
  });
  expect(await notices()).toBe(1);
  await one.profileSaved(ada);
  await until(() => jobsDone === 5);
  expect(await notices()).toBe(2);

  // Other bytes: not offered under the approved id, and off under their own until an operator approves that one.
  const posing = await copyOfApi((await otherImage(() => HASH)).root);
  expect((await posing.as(ada)("GET", "/me/plugins")).body).toMatchObject({ data: [], withdrawn: [{ name: "hello" }] });
  expect((await greet(posing.as(ada))).status).toBe(404);
  expect(lines.some((line) => line.includes("plugin.package_refused") && line.includes("hash"))).toBe(true);
  const next = await otherImage((real) => real);
  const nextImage = (await copyOfApi(next.root)).as(ada);
  expect((await greet(nextImage)).status).toBe(404);
  expect(await operator("on", next.id)).toContain("not approved");
  expect(await operator("on", next.id, join(next.root, "approved.json"))).toBe("on");
  // A page opened with the package before it is not answered by this one; reloaded, it is.
  expect(await nextImage("POST", "/me/plugins/hello/invoke", { input: {}, opened: page })).toMatchObject({
    status: 409,
    code: "installation_changed",
  });
  expect(await greet(nextImage)).toMatchObject(greeted(3, "Ada", "Good day"));
  expect((await greet(asAda)).status).toBe(404);
  expect(await operator("on")).toBe("on");

  // Switched off for everyone while it runs: its write is refused or dropped with its answer, and no copy starts it.
  const write = (method: string, body: string) =>
    method === "com.atproto.space.applyWrites" && body.includes("greetings");
  const reading = servers.owner.gate.holdNext((method) => method === "com.atproto.space.listRecords");
  const running = greet(asAda);
  await reading.reached;
  expect(await operator("off")).toBe("off");
  reading.release();
  expect((await running).status).toBe(404);
  for (const as of [asAda, asAdaElsewhere, asBo]) {
    expect((await greet(as)).status).toBe(404);
    expect((await as("GET", "/me/plugins/hello/ui")).status).toBe(404);
  }
  await one.profileSaved(ada);
  expect(await notices()).toBe(2);

  // What it stored is in the export while it is off, and as it was: the run that was cut off counted nothing.
  const values = { collection: "sh.unset.plugin.value", rkey: "k.greetings", value: { times: 3 } };
  const held = await one.exported(ada);
  expect(held.installed).toEqual([["hello", true, {}]]);
  expect(held.spaces).toMatchObject([{ space: `sh.unset.space.plugin/${KEY}`, available: true }]);
  expect(held.spaces[0]).toHaveProperty("records", expect.arrayContaining([values]));

  // Removed while a write is on its way to the member's PDS: the write does not arrive.
  expect(await operator("on")).toBe("on");
  const writing = servers.owner.gate.holdNext(write);
  const late = greet(asAda);
  await writing.reached;
  expect((await asAdaElsewhere("DELETE", "/me/plugins/hello")).status).toBe(204);
  writing.release();
  expect((await late).status).toBe(404);
  expect((await greet(asAda)).status).toBe(404);

  // What it stored stays the member's, still exported, until they delete it; the other member's is untouched.
  const after = await one.exported(ada);
  expect(after.installed).toEqual([]);
  expect(after.spaces[0]).toHaveProperty("records", expect.arrayContaining([values]));
  expect(await stored(asAda)).toEqual([KEY]);
  expect((await asAda("DELETE", `/me/plugin-data/${encodeURIComponent(KEY)}`)).status).toBe(204);
  expect(await stored(asAda)).toEqual([]);
  expect((await one.exported(ada)).spaces).toEqual([]);
  expect(await stored(asBo)).toEqual([KEY]);
  expect(await greet(asBo)).toMatchObject(greeted(3, "Bo"));

  // Added again it starts from nothing.
  expect((await asAda("PUT", "/me/plugins/hello", install)).status).toBe(204);
  expect(await greet(asAda)).toMatchObject(greeted(1));
}, 180_000);
