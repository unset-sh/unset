// What a follow puts in another member's notification list, through erasure, against real Postgres as `backend`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did, Handle, HandleVerdict } from "../domains/identity/index.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { graphNotices } from "./graph.ts";

let postgres: TestPostgres;
let backend: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  backend = await postgres.connectAs(await postgres.migratedDatabase(), "backend");
});
afterAll(() => postgres.stop());

test("a member who changes handle and then leaves is in nobody's notifications", async () => {
  const [leaving, staying, reader] = ["a", "b", "c"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
    Did,
    Did,
    Did,
  ];
  const userId = crypto.randomUUID();
  const store = createNotificationStore(backend);
  const names = new Map([
    [leaving, "first.test"],
    [staying, "stays.test"],
  ]);
  const { tell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async (did) => ({ status: "verified", handle: names.get(did) as Handle }) },
    settings: { choose: async () => ({ show: true, badge: true }) },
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
  );
  const topics = async () => {
    const read = await inbox.list(new Headers(), 10);
    return read.ok ? read.list.entries.map((entry) => entry.topic) : [];
  };
  // Both of their entries carry the handle they have now, and none the one they gave up.
  expect((await topics()).toSorted()).toEqual(["second.test", "second.test", "stays.test"]);
  await createMemberRows(backend).forget({ did: leaving, userId: crypto.randomUUID(), sessionIds: [] });
  expect(await topics()).toEqual(["stays.test"]);
});

test("a request taken back takes only that member's entry, whoever has the handle by now", async () => {
  const [first, second, reader] = ["d", "e", "f"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
    Did,
    Did,
    Did,
  ];
  const userId = crypto.randomUUID();
  const store = createNotificationStore(backend);
  const names = new Map([[first, "shared.test"]]);
  const { tell, untell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async (did) => ({ status: "verified", handle: names.get(did) as Handle }) },
    settings: { choose: async () => ({ show: true, badge: true }) },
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
  await untell(reader, "friend_request", second);
  expect(await about()).toEqual([first]);
  await untell(reader, "friend_request", first);
  expect(await about()).toEqual([]);
});

test("a request taken back takes an entry from before entries named their member, by its handle", async () => {
  const asking = `did:plc:${"g".repeat(24)}` as Did;
  const userId = crypto.randomUUID();
  const store = createNotificationStore(backend);
  await store.insert(userId, { reason: "friend_request", topic: "old.test" }, new Date());
  await store.insert(userId, { reason: "friend_request", topic: "someone.test" }, new Date());
  const { untell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf: async () => ({ status: "verified", handle: "old.test" as Handle }) },
    settings: { choose: async () => ({ show: true, badge: true }) },
    store,
  });
  await untell("did:plc:reader" as Did, "friend_request", asking);
  const left = (await backend`SELECT topic FROM app.notification WHERE user_id = ${userId}`) as { topic: string }[];
  expect(left).toEqual([{ topic: "someone.test" }]);
});

test("an entry about a member is named by who has the handle now, and by the DID when nobody can tell", async () => {
  const [former, reader] = [`did:plc:${"h".repeat(24)}` as Did, `did:plc:${"i".repeat(24)}` as Did];
  const long = `did:web:${"w".repeat(60)}.unset.ac` as Did;
  const userId = crypto.randomUUID();
  const store = createNotificationStore(backend);
  let verdict: HandleVerdict = { status: "verified", handle: "wanted.unset.ac" as Handle };
  const handleOf = async () => verdict;
  const { tell } = graphNotices({
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    memberUser: async () => userId,
    identity: { handleOf },
    settings: { choose: async () => ({ show: true, badge: true }) },
    store,
  });
  await tell(reader, "new_follower", former);
  await tell(reader, "new_follower", long);
  const viewer = { userId, did: reader, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  const inbox = createNotifications(store, async () => viewer, handleOf);
  const topics = async () => {
    const read = await inbox.list(new Headers(), 10);
    return read.ok ? new Set(read.list.entries.map((entry) => entry.topic)) : undefined;
  };
  expect(await topics()).toEqual(new Set(["wanted.unset.ac"]));
  for (const status of ["invalid", "unavailable"] as const) {
    verdict = { status };
    expect(await topics(), status).toEqual(new Set([former, long]));
  }
  // Words, so the last known name serves; the entry links nowhere by it.
  verdict = { status: "last_known", handle: "wanted.unset.ac" as Handle };
  expect(await topics()).toEqual(new Set(["wanted.unset.ac"]));
});
