// Two copies of the API change one member's blocks, chosen people or preferences, and the first sleeps between its last
// look at its turn and the write's arrival. A list takes the late write, so the second copy
// must wait for it: a newer change is never undone. Where the lock itself is cut, the member's own records refuse it. A sleep is played by holding the request and ending every lease,
// as time would; that a held lock outlives a real sleep is lock.integration.test.ts's to show. The member's server
// stands in; the wiring, the pools and the locks are the real ones. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { LockNamespace, lockNumber, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createNotificationChoices } from "../libs/postgres/notification-choices.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { readPreferences } from "../shared/records/preferences.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { createChatBlocks, type Localpart } from "../domains/chat/account.ts";
import { wireGraph } from "./graph.ts";
import { silent } from "./test-member-grants.ts";

const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const THIRD = "did:plc:kkkkkkkkkkkkkkkkkkkkkkkk" as Did;
/** Ends every connection that holds an advisory lock, as a database that restarts would. */
const CUT_LOCKS = `SELECT count(pg_terminate_backend(pid)) FROM pg_locks WHERE locktype = 'advisory' AND granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
let members = 0;

let postgres: TestPostgres;
let name: string;
let connection: Awaited<ReturnType<TestPostgres["connectionAs"]>>;
const open: Database[] = [];
beforeAll(async () => {
  postgres = await startTestPostgres();
  name = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(name, "backend");
}, 60_000);
afterEach(async () => {
  for (const { ready: _, ...pools } of open.splice(0))
    await Promise.all(Object.values(pools).map((pool) => pool.close({ timeout: 0 })));
});
afterAll(() => postgres?.stop());

type Member = { did: string; read: boolean; write: boolean };
/** Whether a call, by its method and its body, is the one meant. */
type Sent = (nsid: string, body: string) => boolean;
/** The write that puts a record of `collection` there, or takes it away. */
const writing =
  (collection: string, how: "put" | "delete"): Sent =>
  (nsid, body) =>
    nsid === `com.atproto.space.${how}Record`
      ? body.includes(`"${collection}"`)
      : nsid === "com.atproto.space.applyWrites" &&
        (JSON.parse(body) as { writes: { $type: string; collection: string }[] }).writes.some(
          (write) => write.collection === collection && write.$type.endsWith("#delete") === (how === "delete"),
        );
/** Members' servers: each space by its address, with its records and its list. The next `hold`ed write waits to arrive. */
function servers() {
  const spaces = new Map<string, { records: Map<string, unknown>; members: Map<string, Member> }>();
  const published = new Map<string, unknown>();
  /** What each public record that arrived found the member's preference to be. */
  const arrivedUnder: unknown[] = [];
  let held: { is: Sent; answered: boolean; reached: () => void; arrives: Promise<void> } | undefined;
  const answer = async (caller: Did, url: URL, init: RequestInit): Promise<Response> => {
    const sent = [url.pathname.slice("/xrpc/".length), typeof init.body === "string" ? init.body : ""] as const;
    const waits = held?.answered === true && held.is(...sent) ? held : undefined;
    if (waits === undefined) return carryOut(caller, url, init);
    held = undefined;
    const done = await carryOut(caller, url, init);
    waits.reached();
    await waits.arrives;
    return done;
  };
  const carryOut = async (caller: Did, { pathname, searchParams }: URL, init: RequestInit): Promise<Response> => {
    const nsid = pathname.slice("/xrpc/".length);
    const body = (init.body === undefined ? {} : JSON.parse(init.body as string)) as Record<string, unknown>;
    if (held?.is(nsid, typeof init.body === "string" ? init.body : "") === true) {
      const { reached, arrives } = held;
      held = undefined;
      reached();
      await arrives;
    }
    const named = (key: string) => {
      const value = body[key] ?? searchParams.get(key);
      return typeof value === "string" ? value : "";
    };
    const at = named("space");
    const space = spaces.get(at) ?? { records: new Map<string, unknown>(), members: new Map<string, Member>() };
    const collection = named("collection");
    const key = `${collection}/${named("rkey")}`;
    const refused = (error: string) => Response.json({ error, message: error }, { status: 400 });
    switch (nsid) {
      case "com.atproto.space.listSpaces": {
        const uri = `at:space/${caller}/${searchParams.get("spaceType")}/self`;
        return Response.json({ spaces: spaces.has(uri) ? [{ space: uri }] : [] });
      }
      case "com.atproto.space.createSpace": {
        const uri = `at:space/${caller}/${String(body.spaceType)}/self`;
        spaces.set(uri, space);
        return Response.json({ space: uri });
      }
      case "com.atproto.space.getRecord": {
        const value = space.records.get(key);
        return value === undefined ? refused("RecordNotFound") : Response.json({ value, cid: await recordCid(value) });
      }
      case "com.atproto.space.listRecords": {
        const found = [...space.records].filter(([path]) => path.startsWith(`${collection}/`));
        const records = found.map(async ([path, value]) => {
          return {
            collection,
            rkey: path.split("/")[1],
            cid: await recordCid(value),
            value,
          };
        });
        return Response.json({ records: await Promise.all(records) });
      }
      case "com.atproto.space.putRecord":
        space.records.set(key, body.record);
        return Response.json({
          uri: `at://${caller}/${key}`,
          cid: await recordCid(body.record),
        });
      case "com.atproto.space.deleteRecord":
        return space.records.delete(key) ? Response.json({}) : refused("RecordNotFound");
      case "com.atproto.repo.listRecords": {
        const found = [...published].filter(([at]) => at.startsWith(`${caller}/${collection}/`));
        const records = found.map(async ([at, value]) => ({ uri: `at://${at}`, cid: await recordCid(value), value }));
        return Response.json({ records: await Promise.all(records) });
      }
      case "com.atproto.repo.putRecord": {
        const own = spaces.get(`at:space/${caller}/sh.unset.space.private/self`)?.records;
        arrivedUnder.push(readPreferences(own?.get("sh.unset.preferences/self") ?? null).publicFollows);
        published.set(`${caller}/${key}`, body.record);
        return Response.json({ uri: `at://${caller}/${key}`, cid: await recordCid(body.record) });
      }
      case "com.atproto.repo.deleteRecord":
        published.delete(`${caller}/${key}`);
        return Response.json({});
      // Whole or not at all, and refused as @atproto/pds 0.6.0 does (actor-store/space/transactor.js `applyWrites`).
      case "com.atproto.space.applyWrites": {
        const next = new Map(space.records);
        for (const write of body.writes as { $type: string; collection: string; rkey: string; value?: unknown }[]) {
          const path = `${write.collection}/${write.rkey}`;
          const creates = write.$type.endsWith("#create");
          if (creates && next.has(path)) return refused("RecordAlreadyExists");
          if (!creates && !next.has(path)) return refused("RecordNotFound");
          if (write.$type.endsWith("#delete")) next.delete(path);
          else next.set(path, write.value);
        }
        space.records.clear();
        for (const [path, value] of next) space.records.set(path, value);
        return Response.json({ results: [] });
      }
      case "com.atproto.memberspace.listMembers":
        return Response.json({ members: [...space.members.values()] });
      case "com.atproto.memberspace.putMembers":
        for (const member of body.members as Member[]) space.members.set(member.did, member);
        return Response.json({});
      case "com.atproto.memberspace.removeMembers":
        for (const did of body.dids as string[]) space.members.delete(did);
        return Response.json({});
      default:
        return Response.json({});
    }
  };
  return {
    answer,
    published,
    arrivedUnder,
    /** Who the server itself has on `owner`'s list. */
    listOf: (owner: Did, type: string) => [...(spaces.get(`at:space/${owner}/${type}/self`)?.members.keys() ?? [])],
    recordOf: (owner: Did, type: string, path: string) =>
      spaces.get(`at:space/${owner}/${type}/self`)?.records.get(path),
    /** Another app writes `record` into `owner`'s own space. */
    write(owner: Did, type: string, path: string, record: unknown) {
      const space = spaces.get(`at:space/${owner}/${type}/self`);
      if (space === undefined) throw new Error("no such space");
      space.records.set(path, record);
    },
    /**
     * Keeps the next call that `is` one from arriving until `arrive`; it has left its process by then. `answered`: it does
     * arrive, and the answer is kept back instead.
     */
    hold(is: string | Sent, answered = false) {
      const [reached, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = {
        is: typeof is === "string" ? (nsid) => nsid === is : is,
        answered,
        reached: reached.resolve,
        arrives: arrives.promise,
      };
      return { left: reached.promise, arrive: () => arrives.resolve() };
    },
  };
}

/** One copy of the API, as far as a member's graph and preferences go. */
function copy(
  { answer }: ReturnType<typeof servers>,
  chat: string[] = [],
  looks: { held: { reached: () => void; goesOn: Promise<void> } | undefined } = { held: undefined },
) {
  const database = createDatabase(
    {
      PG_HOST: connection.hostname,
      PG_PORT: connection.port,
      PG_DATABASE: connection.database,
      PG_USER: connection.username,
      PG_PASSWORD: { reveal: () => connection.password },
      PG_SSLMODE: "disable",
      PG_POOL_MAX: 2,
      LOCK_POOL_MAX: 2,
      PG_CONNECT_TIMEOUT_S: 5,
    } as unknown as Parameters<typeof createDatabase>[0],
    silent,
  );
  open.push(database);
  const { pdsCall } = createPdsCall({
    client: { restore: async (did) => sessionOver((at, init) => answer(did as Did, at, init)) },
    attempt: (use) => use(),
    endSessions: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  const wired = wireGraph(
    {
      ...database,
      config: { WEB_ORIGIN: "http://127.0.0.1:8080" },
      log: silent,
      pdsCall,
      guard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: "a".repeat(40) }),
      valkey: undefined,
      notificationStore: {},
      memberUser: async () => null,
      identity: {
        handleOf: async () => ({ status: "unknown" }),
        pdsOf: async () => new URL("https://pds.example"),
        resolve: async () => Promise.reject(new Error("no directory")),
      },
    } as never,
    createChatBlocks(
      {
        find: async (did) => {
          looks.held?.reached();
          await looks.held?.goesOn;
          return { localpart: did.slice(-24) as Localpart, state: "ready" };
        },
      },
      {
        ignore: async (_me, _others, on, may) => {
          if (may !== undefined && !(await may())) return false;
          chat.push(on ? "ignored" : "heard");
          return true;
        },
      },
    ),
    undefined,
  );
  return { ...wired, database };
}

/** `late`'s write leaves its copy, which then sleeps; `newer` is asked for at the other; then the write arrives. */
async function overtaken(
  world: ReturnType<typeof servers>,
  nsid: string,
  late: () => Promise<unknown>,
  newer: () => Promise<unknown>,
) {
  const write = world.hold(nsid);
  const sleeping = late();
  await write.left;
  await postgres.sql(name, END_LEASES);
  const asked = newer();
  await Promise.race([asked, Bun.sleep(1_500)]);
  write.arrive();
  return Promise.all([sleeping, asked]);
}

const newMember = () => `did:plc:${"cdefghijlmnopqrstuvwxyz234567".charAt((members += 1) - 1).repeat(24)}` as Did;
const OK = { ok: true };
/** Has `did` signed in here, so others may follow them. */
const keepsSignIn = (did: Did) =>
  postgres.sql(
    name,
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
  );

test("an unblock that arrives late does not lift a newer block", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const ended = await overtaken(
    world,
    "com.atproto.memberspace.removeMembers",
    () => first.graph.unblock(me, OTHER),
    () => second.graph.block(me, OTHER),
  );
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
  expect(ended).toMatchObject([OK, OK]);
});

test("an unblock whose lock was cut before it looked does not lift a newer block", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const look = world.hold("com.atproto.space.listSpaces");
  const lifting = first.graph.unblock(me, OTHER).catch((error: unknown) => error);
  await look.left;
  await cutLocks();
  expect(await second.graph.block(me, OTHER)).toMatchObject(OK);
  look.arrive();
  await lifting;
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
});

/** Cuts every lock, and waits until the copy that held one has heard that its connection is gone. */
async function cutLocks() {
  expect(Number(await postgres.sql(name, CUT_LOCKS))).toBeGreaterThan(0);
  await Bun.sleep(300);
}

test("an unblock that first finishes a half-done block does not lift one made after it looked", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  world.write(me, "sh.unset.space.private", `sh.unset.graph.follow/${OTHER}`, {
    subject: OTHER,
    state: "accepted",
    createdAt: "2026-12-01T00:00:00Z",
  });
  // The last it reads: it has seen the follow that is left.
  const look = world.hold("com.atproto.space.listRecords");
  const lifting = first.graph.unblock(me, OTHER);
  await look.left;
  await Bun.sleep(100);
  await cutLocks();
  expect(await second.graph.block(me, OTHER)).toMatchObject(OK);
  look.arrive();
  expect(await lifting).toMatchObject({ ok: false });
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
});

test("an unblock does not lift a newer block that waits for it", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const look = world.hold("com.atproto.space.listSpaces");
  const lifting = first.graph.unblock(me, OTHER);
  await look.left;
  const blocking = second.graph.block(me, OTHER);
  await Bun.sleep(500);
  look.arrive();
  expect(await Promise.all([lifting, blocking])).toMatchObject([{ ok: false }, OK]);
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
});

test("an unblock whose lock was cut after its last write opens no chat once a newer block closed it", async () => {
  const world = servers();
  const chat: string[] = [];
  const [first, second] = [copy(world, chat), copy(world, chat)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const last = world.hold(writing("sh.unset.graph.block", "delete"), true);
  const lifting = first.graph.unblock(me, OTHER);
  await last.left;
  await cutLocks();
  expect(await second.graph.block(me, OTHER)).toMatchObject(OK);
  last.arrive();
  expect(await lifting).toMatchObject({ ok: false });
  expect(chat).toEqual(["ignored", "ignored"]);
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
});

/** `late`'s write leaves its copy, which then loses its lock; `newer` is done before that write arrives. */
async function outrun(
  world: ReturnType<typeof servers>,
  sent: Sent,
  late: () => Promise<unknown>,
  newer: () => Promise<unknown>,
) {
  const write = world.hold(sent);
  const cut = late();
  await write.left;
  await cutLocks();
  expect(await newer()).toMatchObject(OK);
  write.arrive();
  return cut;
}

test("a block's removal that was already sent does not take a newer block with it", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const lifted = await outrun(
    world,
    writing("sh.unset.graph.block", "delete"),
    () => first.graph.unblock(me, OTHER),
    () => second.graph.block(me, OTHER),
  );
  expect(lifted).toMatchObject({ ok: false });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
});

test("someone let into the inbox late, after a newer block, leaves a visit due that bars them again", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const lifted = await outrun(
    world,
    (nsid, body) => nsid.endsWith(".removeMembers") && body.includes("sh.unset.space.inbox"),
    () => first.graph.unblock(me, OTHER),
    () => second.graph.block(me, OTHER),
  );
  expect(lifted).toMatchObject({ ok: false });
  // The list takes no condition, so the late write lands; the block itself stands all along. What the visit does is
  // modules/graph/overtaken.test.ts's to show: these servers cannot be asked who wrote to an inbox.
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
  expect(Number(await postgres.sql(name, `SELECT count(*) FROM app.graph_due WHERE did = '${me}'`))).toBe(1);
});

test("an unblock that nothing overtakes leaves no visit behind", async () => {
  const world = servers();
  const { graph } = copy(world);
  const me = newMember();
  expect(await graph.block(me, OTHER)).toMatchObject(OK);
  expect(await graph.unblock(me, OTHER)).toMatchObject(OK);
  expect(await graph.safety(me, OTHER)).toMatchObject({ value: { blocked: false } });
  expect(Number(await postgres.sql(name, `SELECT count(*) FROM app.graph_due WHERE did = '${me}'`))).toBe(0);
});

test("a follow that was already sent does not come back once it was ended", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const [me, other] = [newMember(), newMember()];
  await keepsSignIn(other);
  expect(await first.graph.ask(me, other, "follow")).toMatchObject(OK);
  expect(await first.graph.end(me, other, "follow")).toMatchObject(OK);
  const again = await outrun(
    world,
    writing("sh.unset.graph.follow", "put"),
    () => first.graph.ask(me, other, "follow"),
    () => second.graph.end(me, other, "follow"),
  );
  expect(again).toMatchObject({ ok: false });
  expect(await second.graph.side(me, other, "follow")).toEqual({ ok: true, value: "none" });
  expect(world.listOf(other, "sh.unset.space.followers")).toEqual([]);
});

test("an unblock that loses its lock while chat looks up the accounts does not open chat after a newer block", async () => {
  const world = servers();
  const chat: string[] = [];
  const looks = { held: undefined as { reached: () => void; goesOn: Promise<void> } | undefined };
  const [first, second] = [copy(world, chat, looks), copy(world, chat)];
  const me = newMember();
  expect(await first.graph.block(me, OTHER)).toMatchObject(OK);
  const [reached, goesOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  looks.held = { reached: reached.resolve, goesOn: goesOn.promise };
  const lifting = first.graph.unblock(me, OTHER);
  await reached.promise;
  await cutLocks();
  expect(await second.graph.block(me, OTHER)).toMatchObject(OK);
  goesOn.resolve();
  expect(await lifting).toMatchObject({ ok: false });
  expect(chat).toEqual(["ignored", "ignored"]);
});

test.each([
  ["taken off again", (graph: ReturnType<typeof copy>["graph"], me: Did) => graph.choose(me, OTHER, false)],
  ["blocked", (graph: ReturnType<typeof copy>["graph"], me: Did) => graph.block(me, OTHER)],
])("someone added to the chosen people late is not left there once %s", async (_how, newer) => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  const ended = await overtaken(
    world,
    "com.atproto.memberspace.putMembers",
    () => first.graph.choose(me, OTHER, true),
    () => newer(second.graph, me),
  );
  // The newer change was on record when the late one looked again after its write, so that one took them off itself.
  expect(ended).toMatchObject([{ ok: false, failure: "failed" }, OK]);
  expect(await second.graph.chosen(me)).toEqual({ ok: true, value: [] });
  expect(world.listOf(me, "sh.unset.space.chosen")).toEqual([]);
});

test("someone added to the chosen people late is kept when nobody takes them off", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  const ended = await overtaken(
    world,
    "com.atproto.memberspace.putMembers",
    () => first.graph.choose(me, OTHER, true),
    () => second.graph.choose(me, THIRD, true),
  );
  expect(ended).toMatchObject([OK, OK]);
  expect(world.listOf(me, "sh.unset.space.chosen").toSorted()).toEqual([OTHER, THIRD]);
});

test("preferences that arrive late do not go over newer ones", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = newMember();
  const { preferences } = first.routes;
  expect(await preferences.edit(me, { searchSafeSearch: 1 })).toMatchObject(OK);
  const ended = await overtaken(
    world,
    "com.atproto.space.putRecord",
    () => preferences.edit(me, { searchSafeSearch: 0 }),
    () => second.routes.preferences.edit(me, { searchSafeSearch: 2, externalContent: "always" } as never),
  );
  expect(ended).toMatchObject([OK, OK]);
  expect(await second.routes.preferences.get(me)).toMatchObject({
    preferences: { searchSafeSearch: 2, externalContent: "always" },
  });
});

const HIDE_PEOPLE = [{ source: "people", show: false }] as const;
const signedUp = async () => {
  const did = newMember();
  const [userId = ""] = await signUp((text) => postgres.sql(name, text), did);
  return { did, userId };
};

test.each(["notifications first", "privacy first"])(
  "two forms that save different sections of one record at once lose neither: %s",
  async (order) => {
    const world = servers();
    const [first, second] = [copy(world), copy(world)];
    const me = await signedUp();
    const hides = ({ notificationSettings }: typeof first) => notificationSettings.edit(me, HIDE_PEOPLE);
    const narrows = ({ routes }: typeof first) => routes.preferences.edit(me.did, { friendRequests: "nobody" });
    const [late, newer] = order === "privacy first" ? [narrows, hides] : [hides, narrows];
    const ended = await overtaken(
      world,
      "com.atproto.space.putRecord",
      () => late(first),
      () => newer(second),
    );
    expect(ended).toMatchObject([OK, OK]);
    expect(world.recordOf(me.did, "sh.unset.space.private", "sh.unset.preferences/self")).toMatchObject({
      privacy: { friendRequests: "nobody" },
      notifications: { sources: [{ source: "people", show: false }] },
    });
  },
);

test("work that holds every graph lock and tells each other's members still saves what they hid", async () => {
  const world = servers();
  const { database, notificationSettings } = copy(world);
  const choices = createNotificationChoices(database.pool);
  const members = [await signedUp(), await signedUp(), await signedUp()];
  for (const { userId } of members) {
    const cutOff = crypto.randomUUID();
    await choices.mute(userId, ["people"], cutOff);
    await choices.wait(userId, cutOff);
  }
  const holding = Promise.withResolvers<void>();
  let held = 0;
  const wanted = await Promise.all(
    members.map(({ did }, n) =>
      withAdvisoryLock({ pool: database.graphLockPool, log: silent }, LockNamespace.graph, did, async () => {
        held += 1;
        if (held === members.length) holding.resolve();
        await holding.promise;
        const next = members[(n + 1) % members.length];
        if (next === undefined) throw new Error("no member");
        return await notificationSettings.wants(next, { reason: "new_follower" });
      }),
    ),
  );
  expect(wanted).toEqual([false, false, false]);
  for (const { userId } of members) expect((await choices.of(userId)).muted).toEqual([]);
});

/** A member who publishes whom they follow, with one follow that is not public yet. */
async function publisher(world: ReturnType<typeof servers>, { routes }: ReturnType<typeof copy>) {
  const me = newMember();
  expect(await routes.preferences.edit(me, { publicFollows: true })).toMatchObject(OK);
  world.write(me, "sh.unset.space.private", `sh.unset.graph.follow/${OTHER}`, {
    subject: OTHER,
    state: "accepted",
    createdAt: "2026-12-01T00:00:00Z",
  });
  return me;
}

test.each(["off", "back to the default"])("no follow is made public once publishing is %s", async (how) => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = await publisher(world, first);
  const edit = how === "off" ? { publicFollows: false } : { reset: ["publicFollows"] as const };
  const ended = await overtaken(
    world,
    "com.atproto.repo.putRecord",
    () => first.graph.publish(me),
    () => second.routes.preferences.edit(me, edit),
  );
  expect(ended).toMatchObject([OK, OK]);
  expect(world.arrivedUnder).toEqual([true]);
  expect([...world.published.keys()]).toEqual([]);
});

test("a save that lost its turn with the publisher is not made", async () => {
  const world = servers();
  const [first, second] = [copy(world), copy(world)];
  const me = await publisher(world, first);
  const look = world.hold("com.atproto.space.getRecord");
  const saving = second.routes.preferences.edit(me, { publicFollows: false });
  await look.left;
  const lock = `SELECT count(pg_terminate_backend(pid)) FROM pg_locks WHERE locktype = 'advisory' AND granted
    AND (classid::bigint << 32 | objid::bigint) = ${lockNumber(LockNamespace.graph, me)}`;
  expect(Number(await postgres.sql(name, lock))).toBe(1);
  await Bun.sleep(300);
  look.arrive();
  expect(await saving).toMatchObject({ ok: false });
  expect(await first.routes.preferences.get(me)).toMatchObject({ preferences: { publicFollows: true } });
});
