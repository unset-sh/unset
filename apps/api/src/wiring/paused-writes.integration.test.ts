// Two copies of the API change one member's blocks, chosen people or preferences, and the first sleeps between its last
// look at its turn and the write's arrival. Nothing at the member's server refuses the late write, so the second copy
// must wait for it: a newer change is never undone. A sleep is played by holding the request and ending every lease,
// as time would; that a held lock outlives a real sleep is lock.integration.test.ts's to show. The member's server
// stands in; the wiring, the pools and the locks are the real ones. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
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
/** Members' servers: each space by its address, with its records and its list. The next `hold`ed write waits to arrive. */
function servers() {
  const spaces = new Map<string, { records: Map<string, unknown>; members: Map<string, Member> }>();
  let held: { nsid: string; reached: () => void; arrives: Promise<void> } | undefined;
  const answer = async (caller: Did, { pathname, searchParams }: URL, init: RequestInit): Promise<Response> => {
    const nsid = pathname.slice("/xrpc/".length);
    const body = (init.body === undefined ? {} : JSON.parse(init.body as string)) as Record<string, unknown>;
    if (held?.nsid === nsid) {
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
    /** Who the server itself has on `owner`'s list. */
    listOf: (owner: Did, type: string) => [...(spaces.get(`at:space/${owner}/${type}/self`)?.members.keys() ?? [])],
    /** Keeps the next call of `nsid` from arriving until `arrive`; it has left its process by then. */
    hold(nsid: string) {
      const [reached, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { nsid, reached: reached.resolve, arrives: arrives.promise };
      return { left: reached.promise, arrive: () => arrives.resolve() };
    },
  };
}

/** One copy of the API, as far as a member's graph and preferences go. */
function copy({ answer }: ReturnType<typeof servers>) {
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
  return wireGraph(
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
    { keep: async () => true, sync: async () => true },
    undefined,
  );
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

const newMember = () => `did:plc:${"cdefghij".charAt((members += 1) - 1).repeat(24)}` as Did;
const OK = { ok: true };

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
  expect(Number(await postgres.sql(name, CUT_LOCKS))).toBeGreaterThan(0);
  // Its copy hears that the connection is gone a moment later.
  await Bun.sleep(300);
  expect(await second.graph.block(me, OTHER)).toMatchObject(OK);
  look.arrive();
  await lifting;
  expect(await second.memberLists.barred(me)).toEqual({ ok: true, value: [OTHER] });
  expect(await second.graph.safety(me, OTHER)).toMatchObject({ value: { blocked: true } });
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
