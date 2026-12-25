// What a block does to the blocker's notification list, over HTTP: real sessions, locks and notifications in Postgres.
// The members' personal data servers, their handles and their notification settings stand in, and a request can be held
// while it is announced. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import type { Did, Handle } from "../shared/identity/index.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { LockNamespace, lockOn } from "../libs/postgres/lock.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { graphNotices } from "./graph.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const ASKER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const SOMEONE = "did:plc:cccccccccccccccccccccccc" as Did;
const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPool: Pool;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let app: ReturnType<typeof internalApi>;
let tokens: Map<Did, string>;
/** Each member's handle now. */
let handles: Map<Did, string>;
/** Where a request being announced is held; it goes straight on unless a test says otherwise. */
let hold: { beforeWriting: () => Promise<void>; afterWriting: () => Promise<void> };

/** The members' own servers, each answering at once. */
function servers(): Pick<GraphPorts, "own" | "foreign" | "members" | "reader"> {
  const records = new Map<string, unknown>();
  const lists = new Map<string, Set<string>>();
  const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const at = (...parts: string[]) => parts.join(" ");
  const list = (did: Did, type: string) => {
    const held = lists.get(at(did, type)) ?? new Set<string>();
    lists.set(at(did, type), held);
    return held;
  };
  const under = (prefix: string) =>
    [...records]
      .filter(([key]) => key.startsWith(`${prefix} `))
      .map(([key, value]) => ({ rkey: key.slice(prefix.length + 1), value }));
  return {
    own: {
      get: (did, type, key) => {
        const value = records.get(at(did, type, key));
        return ok(value === undefined ? null : { value });
      },
      getAll: (did, keys) =>
        ok(
          keys.map(([type, key]) => {
            const value = records.get(at(did, type, key));
            return value === undefined ? null : { value };
          }),
        ),
      list: (did, type) => ok(under(at(did, type))),
      put: (did, type, key, value) => ok(records.set(at(did, type, key), value)),
      remove: (did, type, key) => ok(records.delete(at(did, type, key))),
      refuseLate: () => ok(undefined),
    },
    foreign: {
      create: (did, space, type, key, value) =>
        ok(!records.has(at(space, did, type, key)) && records.set(at(space, did, type, key), value) !== undefined),
      put: (did, space, type, key, value) => ok(records.set(at(space, did, type, key), value)),
      remove: (did, space, type, key) => ok(records.delete(at(space, did, type, key))),
    },
    members: {
      ensure: () => ok(""),
      add: (did, type, dids) => {
        dids.forEach((one) => list(did, type).add(one));
        return ok({ repeated: false });
      },
      remove: (did, type, dids) => {
        dids.forEach((one) => list(did, type).delete(one));
        return ok({ repeated: false });
      },
      list: (did, type) => ok([...list(did, type)]),
      bar: (did, dids) => ok(dids.forEach((one) => list(did, "barred").add(one))),
      barred: (did) => ok([...list(did, "barred")]),
    },
    reader: {
      discoverInbox: async (did) => ({ ok: true, space: `at:space/${did}/sh.unset.space.inbox/self` }),
      read: async (_viewer, space, writer, type, key) => {
        const value = records.get(at(space, writer, type, key));
        return value === undefined ? { ok: false, reason: "not_found" } : { ok: true, value };
      },
      list: async (_viewer, space, writer, type) => ({ ok: true, records: under(at(space, writer, type)) }),
      writers: async () => ({ ok: true, repos: [] }),
    },
  };
}

const ask = async (who: Did, method: string, path: string) => {
  const response = await app.handle(
    new Request(`http://backend${path}`, { method, headers: { authorization: `Bearer ${tokens.get(who)}` } }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const requestFrom = async (who: Did) => (await ask(who, "PUT", `/users/${ME}/friend`)).body.state;
const block = async (whom: Did) => (await ask(ME, "PUT", `/users/${whom}/block`)).status;
/** The entries of my notification list, each with the handle it was sent under. */
const announced = async () => {
  const { body } = await ask(ME, "GET", "/me/notifications");
  return (body.data as { reason: string; topic: string }[]).map((entry) => `${entry.reason} ${entry.topic}`).toSorted();
};

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
}, 60_000);
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  tokens = new Map();
  for (const did of [ME, ASKER, SOMEONE]) tokens.set(did, await members.signIn(did));
  handles = new Map([
    [ME, "me.test"],
    [ASKER, "asker.test"],
    [SOMEONE, "someone.test"],
  ]);
  hold = { beforeWriting: async () => {}, afterWriting: async () => {} };
  const store = createNotificationStore(pool);
  const userOf = async (did: Did) => {
    const headers = new Headers({ authorization: `Bearer ${tokens.get(did)}` });
    return (await members.sessions.viewer(headers))?.userId as string;
  };
  let keys = 0;
  const handleOf = async (did: Did) => ({ status: "verified", handle: handles.get(did) as Handle }) as const;
  app = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer: { may: async () => "allow" },
      notifications: createNotifications(
        store,
        (headers) => members.sessions.viewer(headers),
        handleOf,
        nothingHidden(pool),
      ),
      graph: createGraph({
        ...servers(),
        ended: createAccessEnded(pool),
        serialize: (did, work) => lockOn({ pool: lockPool, log }, LockNamespace.graph)(did, work),
        hasProfile: async () => "yes",
        knownHere: async () => true,
        active: async () => true,
        ...graphNotices({
          log,
          memberUser: (did) => userOf(did as Did),
          identity: { handleOf },
          settings: {
            wants: async () => {
              await hold.beforeWriting();
              return true;
            },
          },
          store: {
            ...store,
            insertUnder: async (...entry) => {
              const written = await store.insertUnder(...entry);
              await hold.afterWriting();
              return written;
            },
          },
        }),
        newKey: () => `k${(keys += 1)}`,
        now: () => new Date().toISOString(),
      }),
    }),
  );
});

describe("blocking someone who asked to be friends", () => {
  test("takes their request out of the notifications, and nobody else's", async () => {
    expect([await requestFrom(ASKER), await requestFrom(SOMEONE)]).toEqual(["pending", "pending"]);
    expect(await announced()).toEqual(["friend_request asker.test", "friend_request someone.test"]);
    expect(await block(ASKER)).toBe(200);
    expect(await announced()).toEqual(["friend_request someone.test"]);
  });

  test.each(["beforeWriting", "afterWriting"] as const)(
    "leaves nothing of a request held %s its notification when they change handle and are blocked",
    async (step) => {
      const [reached, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      hold[step] = () => {
        reached.resolve();
        return release.promise;
      };
      const asking = requestFrom(ASKER);
      await reached.promise;
      try {
        handles.set(ASKER, "renamed.test");
        expect(await block(ASKER)).toBe(200);
        expect(await announced()).toEqual([]);
      } finally {
        release.resolve();
      }
      // The asker is not told of the block.
      expect(await asking).toBe("pending");
      expect(await announced()).toEqual([]);
    },
  );

  test("takes their request out after they changed handle", async () => {
    await requestFrom(ASKER);
    handles.set(ASKER, "renamed.test");
    expect(await announced()).toEqual(["friend_request renamed.test"]);
    expect(await block(ASKER)).toBe(200);
    expect(await announced()).toEqual([]);
  });

  test("leaves the request of whoever has their old handle now", async () => {
    await requestFrom(ASKER);
    handles.set(ASKER, "renamed.test").set(SOMEONE, "asker.test");
    await requestFrom(SOMEONE);
    expect((await announced()).toSorted()).toEqual(["friend_request asker.test", "friend_request renamed.test"]);
    expect(await block(ASKER)).toBe(200);
    expect(await announced()).toEqual(["friend_request asker.test"]);
    // The entry that stays is the new holder's: blocking them takes it too.
    expect(await block(SOMEONE)).toBe(200);
    expect(await announced()).toEqual([]);
  });

  test("announces nothing once the block is lifted, until they ask anew", async () => {
    await requestFrom(ASKER);
    await block(ASKER);
    expect((await ask(ME, "DELETE", `/users/${ASKER}/block`)).status).toBe(200);
    expect(await announced()).toEqual([]);
  });
});
