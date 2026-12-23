// What a member is told of a space of theirs that was open to others, against real Postgres as `backend`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Did } from "../shared/identity/index.ts";
import { SPACE_POLICIES } from "../libs/atproto/pds/space-repo.ts";
import { spaceNotices } from "./space-notices.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());

const ME = `did:plc:${"a".repeat(24)}` as Did;

test("a member is told once a day of each space, while it is open and once it is closed, whatever they hide", async () => {
  const userId = (await signUp((text) => postgres.sql(database, text), ME))[0] ?? "";
  const store = createNotificationStore(backend);
  const tell = spaceNotices(async (did) => (did === ME ? userId : null), store);
  // Every write to a space that stays open finds it again.
  for (const _write of [1, 2]) await tell(ME, "sh.unset.space.private", "open");
  await tell(ME, "sh.unset.space.private", "closed");
  await tell(ME, "sh.unset.space.friends", "open");
  const viewer = { userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  const { entries } = await store.list(viewer, 10);
  // Listed though the member's choices were never read, as any other sender's would not be.
  expect(entries.map(({ reason, topic }) => `${reason}: ${topic}`)).toEqual([
    "space_open: what you share with friends",
    "space_closed: what you keep to yourself",
    "space_open: what you keep to yourself",
  ]);
});

test("each kind of space has words of its own, and someone who is no member is told nothing", async () => {
  const sent: (string | undefined)[] = [];
  const store = { insertUnder: async (_user: string, { topic }: { topic?: string }) => (sent.push(topic), true) };
  const tell = spaceNotices(async (did) => (did === ME ? "user" : null), store);
  for (const type of Object.keys(SPACE_POLICIES)) await tell(ME, type, "open");
  expect(new Set(sent).size).toBe(Object.keys(SPACE_POLICIES).length);
  await tell(`did:plc:${"b".repeat(24)}` as Did, "sh.unset.space.private", "open");
  expect(sent).toHaveLength(Object.keys(SPACE_POLICIES).length);
});
