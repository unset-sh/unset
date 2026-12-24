// What a follow or a community puts in a member's notification list, through erasure, against real Postgres as `backend`.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Did, Handle, HandleVerdict } from "../shared/identity/index.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { communityTell } from "./communities.ts";
import { graphNotices } from "./graph.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
const userOf = async (did: Did) => (await signUp((text) => postgres.sql(database, text), did))[0] ?? "";

test("a member who changes handle and then leaves is in nobody's notifications", async () => {
  const [leaving, staying, reader] = ["a", "b", "c"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
    Did,
    Did,
    Did,
  ];
  const userId = await userOf(reader);
  const store = createNotificationStore(backend);
  const names = new Map([
    [leaving, "first.test"],
    [staying, "stays.test"],
  ]);
  const { tell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async (did) => ({ status: "verified", handle: names.get(did) as Handle }) },
    settings: { wants: async () => true },
    store,
  });
  await tell(reader, "new_follower", leaving);
  await tell(reader, "new_follower", staying);
  names.set(leaving, "second.test");
  await tell(reader, "friend_request", leaving);
  const viewer = { userId, did: reader, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  const inbox = createNotifications(
    store,
    async () => viewer,
    async (did) => ({ status: "verified", handle: names.get(did) as Handle }),
    nothingHidden(backend),
  );
  const topics = async () => {
    const read = await inbox.list(new Headers(), 10);
    return read.ok ? read.list.entries.map((entry) => entry.topic) : [];
  };
  // Both of their entries carry the handle they have now, and none the one they gave up.
  expect((await topics()).toSorted()).toEqual(["second.test", "second.test", "stays.test"]);
  await eraseRows(backend, { did: leaving });
  expect(await topics()).toEqual(["stays.test"]);
});

test("a request taken back takes only that member's entry, whoever has the handle by now", async () => {
  const [first, second, reader] = ["d", "e", "f"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
    Did,
    Did,
    Did,
  ];
  const userId = await userOf(reader);
  const store = createNotificationStore(backend);
  const names = new Map([[first, "shared.test"]]);
  const { tell, untell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async (did) => ({ status: "verified", handle: names.get(did) as Handle }) },
    settings: { wants: async () => true },
    store,
  });
  const about = async () =>
    ((await backend`SELECT about FROM app.notification WHERE user_id = ${userId}`) as { about: string }[])
      .map((row) => row.about)
      .toSorted();
  await tell(reader, "friend_request", first);
  // The handle moves to another member, who asks too.
  names.set(first, "moved.test").set(second, "shared.test");
  await tell(reader, "friend_request", second);
  expect(await about()).toEqual([first, second]);
  await untell(reader, "friend_request", second, "all");
  expect(await about()).toEqual([first]);
  await untell(reader, "friend_request", first, "all");
  expect(await about()).toEqual([]);
});

test("a request taken back takes an entry from before entries named their member, by its handle", async () => {
  const [asking, reader] = [`did:plc:${"g".repeat(24)}` as Did, `did:plc:${"j".repeat(24)}` as Did];
  const userId = await userOf(reader);
  const store = createNotificationStore(backend);
  await store.insert(userId, { reason: "friend_request", topic: "old.test" }, new Date());
  await store.insert(userId, { reason: "friend_request", topic: "someone.test" }, new Date());
  const { untell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async () => ({ status: "verified", handle: "old.test" as Handle }) },
    settings: { wants: async () => true },
    store,
  });
  await untell(reader, "friend_request", asking, "all");
  const left = (await backend`SELECT topic FROM app.notification WHERE user_id = ${userId}`) as { topic: string }[];
  expect(left).toEqual([{ topic: "someone.test" }]);
});

test("an entry about a member is named by who has the handle now, and by the DID when nobody can tell", async () => {
  const [former, reader] = [`did:plc:${"h".repeat(24)}` as Did, `did:plc:${"i".repeat(24)}` as Did];
  const long = `did:web:${"w".repeat(60)}.unset.ac` as Did;
  const userId = await userOf(reader);
  const store = createNotificationStore(backend);
  let verdict: HandleVerdict = { status: "verified", handle: "wanted.unset.ac" as Handle };
  const handleOf = async () => verdict;
  const { tell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf },
    settings: { wants: async () => true },
    store,
  });
  await tell(reader, "new_follower", former);
  await tell(reader, "new_follower", long);
  const viewer = { userId, did: reader, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  const inbox = createNotifications(store, async () => viewer, handleOf, nothingHidden(backend));
  const topics = async () => {
    const read = await inbox.list(new Headers(), 10);
    return read.ok ? new Set(read.list.entries.map((entry) => entry.topic)) : undefined;
  };
  expect(await topics()).toEqual(new Set(["wanted.unset.ac"]));
  // The entry says who did something, so a name from before an outage does not serve either.
  const unproven: HandleVerdict[] = [
    { status: "invalid" },
    { status: "unavailable" },
    { status: "last_known", handle: "wanted.unset.ac" as Handle },
  ];
  for (verdict of unproven) expect(await topics(), verdict.status).toEqual(new Set([former, long]));
});

test("one that could not be stored says so, so that whoever sent it can try again", async () => {
  const [about, reader] = [`did:plc:${"5".repeat(24)}` as Did, `did:plc:${"6".repeat(24)}` as Did];
  const userId = await userOf(reader);
  const store = createNotificationStore(backend);
  const lines: string[] = [];
  let away = true;
  const { tell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: (line) => void lines.push(line) }),
    memberUser: async () => userId,
    identity: { handleOf: async () => ({ status: "invalid" }) },
    settings: { wants: async () => true },
    store: {
      ...store,
      insertUnder: async (...entry) => {
        if (away) throw new Error("postgres is away");
        return store.insertUnder(...entry);
      },
    },
  });
  await expect(tell(reader, "new_follower", about, "first")).rejects.toThrow("postgres is away");
  expect(lines.join()).toContain("graph.tell_failed");
  away = false;
  await tell(reader, "new_follower", about, "first");
  // Told already is told.
  await tell(reader, "new_follower", about, "first");
  expect(await backend`SELECT about FROM app.notification WHERE user_id = ${userId}`).toHaveLength(1);
});

describe("a notice held up while the member's settings are read", () => {
  const [about, reader] = [`did:plc:${"j".repeat(24)}` as Did, `did:plc:${"k".repeat(24)}` as Did];
  let readerId: string;
  beforeAll(async () => {
    readerId = await userOf(reader);
  });
  /** What the reader has once `meanwhile` happened between the read and the entry. */
  const after = async (meanwhile: () => Promise<unknown>) => {
    await backend`DELETE FROM app.notification WHERE user_id = ${readerId}`;
    const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const { tell } = graphNotices({
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      memberUser: async () => readerId,
      identity: { handleOf: async () => ({ status: "invalid" }) },
      settings: {
        wants: async () => {
          reached.resolve();
          await go.promise;
          return true;
        },
      },
      store: createNotificationStore(backend),
    });
    const told = tell(reader, "new_follower", about);
    await reached.promise;
    await meanwhile();
    go.resolve();
    await told;
    return (await backend`SELECT reason FROM app.notification WHERE user_id = ${readerId}`) as unknown[];
  };
  afterEach(async () => {
    await postgres.sql(database, "DELETE FROM app.erased_member");
    await backend`DELETE FROM app.erasure_pending`;
  });

  test("arrives when neither member leaves", async () => {
    expect(await after(async () => undefined)).toHaveLength(1);
  });

  test.each([
    ["the member it is about", about],
    ["the member it is for", reader],
  ])("is not kept once %s was erased, or that has begun", async (_who, did) => {
    const userId = did === reader ? readerId : crypto.randomUUID();
    expect(await after(() => eraseRows(backend, { did, userId }))).toEqual([]);
    await postgres.sql(database, "DELETE FROM app.erased_member");
    await backend`DELETE FROM app.erasure_pending`;
    expect(await after(() => backend`INSERT INTO app.erasure_pending (did, next_at) VALUES (${did}, now())`)).toEqual(
      [],
    );
  });
});

describe("a community's notice held up while the member's settings are read", () => {
  const [group, member] = [`did:plc:${"n".repeat(24)}` as Did, `did:plc:${"o".repeat(24)}` as Did];
  let userId: string;
  beforeAll(async () => {
    userId = await userOf(member);
  });
  /** What the member has once `meanwhile` happened between the read and the entry. */
  const after = async (reason: "community_join_request" | "community_accepted", meanwhile: () => Promise<unknown>) => {
    await backend`DELETE FROM app.notification WHERE user_id = ${userId}`;
    const tell = communityTell({
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      memberUser: async () => userId,
      settings: {
        wants: async () => {
          await meanwhile();
          return true;
        },
      },
      store: createNotificationStore(backend),
    });
    await tell(member, reason, group, "bikers.test");
    return (await backend`SELECT reason FROM app.notification WHERE user_id = ${userId}`) as unknown[];
  };
  afterEach(async () => {
    await postgres.sql(database, "DELETE FROM app.erased_member");
    await backend`DELETE FROM app.erasure_pending`;
  });

  describe.each(["community_join_request", "community_accepted"] as const)("%s", (reason) => {
    test("arrives when the member stays", async () => {
      expect(await after(reason, async () => undefined)).toEqual([{ reason }]);
    });

    test("is not kept once the member's erasure has begun", async () => {
      expect(
        await after(reason, () => backend`INSERT INTO app.erasure_pending (did, next_at) VALUES (${member}, now())`),
      ).toEqual([]);
    });

    test("is not kept once the member was erased", async () => {
      const erase = () => eraseRows(backend, { did: member, userId });
      expect(await after(reason, erase)).toEqual([]);
    });
  });
});

test("an erasure waits for a notice being written, and then takes it", async () => {
  const [about, reader] = [`did:plc:${"l".repeat(24)}` as Did, `did:plc:${"m".repeat(24)}` as Did];
  const userId = await userOf(reader);
  const [written, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  /** `backend`, whose transactions end only when told to. */
  const slow = new Proxy(backend, {
    get: (pool, key) =>
      key === "begin"
        ? (work: (tx: Pool) => Promise<unknown>) =>
            pool.begin(async (tx) => {
              const value = await work(tx);
              written.resolve();
              await go.promise;
              return value;
            })
        : (Reflect.get(pool, key) as unknown),
  });
  const kept = createNotificationStore(slow).insertUnder(userId, { reason: "new_follower", about }, 1, 24, [
    reader,
    about,
  ]);
  await written.promise;
  const erased = eraseRows(backend, { did: about });
  await Bun.sleep(300);
  go.resolve();
  expect(await kept).toBe(true);
  await erased;
  expect((await backend`SELECT 1 FROM app.notification WHERE user_id = ${userId}`) as unknown[]).toEqual([]);
});
