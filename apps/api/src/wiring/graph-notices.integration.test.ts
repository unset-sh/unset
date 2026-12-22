// What a follow puts in another member's notification list, through erasure, against real Postgres as `backend`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did, Handle } from "../domains/identity/index.ts";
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
    handles: { verifyHandle: async (did) => ({ status: "verified", handle: names.get(did) as Handle, checkedAt: 0 }) },
    settings: { choose: async () => ({ show: true, badge: true }) },
    store,
  });
  await tell(reader, "new_follower", leaving);
  await tell(reader, "new_follower", staying);
  names.set(leaving, "second.test");
  await tell(reader, "friend_request", leaving);
  const topics = async () => {
    const viewer = { userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
    return (await store.list(viewer, 10)).entries.map((entry) => entry.topic);
  };
  expect((await topics()).toSorted()).toEqual(["first.test", "second.test", "stays.test"]);
  await createMemberRows(backend).forget({ did: leaving, userId: crypto.randomUUID(), sessionIds: [] });
  expect(await topics()).toEqual(["stays.test"]);
});
