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

const viewerOf = (userId: string) => ({ userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) });
/** A new member, what tells them, and what their list then says, newest first. */
async function member(did: Did) {
  const userId = (await signUp((text) => postgres.sql(database, text), did))[0] ?? "";
  const store = createNotificationStore(backend);
  const listed = async () =>
    (await store.list(viewerOf(userId), 20)).entries.map(({ reason, topic }) => `${reason}: ${topic}`);
  return { userId, tell: spaceNotices(async (asked) => (asked === did ? userId : null), store), listed };
}
const [A, B, C, D, E] = ["a", "b", "c", "d", "e"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
  Did,
  Did,
  Did,
  Did,
  Did,
];
const PRIVATE = "sh.unset.space.private";

test("a member is told once a day of each space and state, whatever they hide", async () => {
  const { tell, listed } = await member(A);
  // Every write to a space that stays open finds it again: an equal notice is there, and that is enough.
  for (const _write of [1, 2]) await tell(A, PRIVATE, "open");
  for (const _write of [1, 2]) await tell(A, PRIVATE, "closed");
  await tell(A, "sh.unset.space.friends", "open");
  for (const _look of [1, 2]) await tell(A, "sh.unset.space.friends", "limited");
  await tell(A, "sh.unset.space.friends", "open");
  // Listed though the member's choices were never read, as any other sender's would not be.
  expect(await listed()).toEqual([
    "space_limited: what you share with friends",
    "space_open: what you share with friends",
    "space_closed: what you keep to yourself",
    "space_open: what you keep to yourself",
  ]);
});

test("the member is told that what plugins keep for them was open", async () => {
  const { tell, listed } = await member(E);
  await tell(E, "sh.unset.space.plugin", "open");
  expect(await listed()).toEqual(["space_open: what plugins keep for you"]);
});

test("a space opened again after it was closed is told of again on the same day", async () => {
  const { tell, listed } = await member(B);
  for (const state of ["open", "closed", "open", "open"] as const) await tell(B, PRIVATE, state);
  expect((await listed()).map((entry) => entry.split(":")[0])).toEqual(["space_open", "space_closed", "space_open"]);
});

test("two writes that find a space open together leave one notice", async () => {
  const { tell, listed } = await member(C);
  await Promise.all([1, 2, 3, 4].map(() => tell(C, PRIVATE, "open")));
  expect(await listed()).toHaveLength(1);
});

test("a notice that cannot be stored throws, so nothing is changed: no member, or one who is leaving", async () => {
  const { tell } = await member(D);
  await expect(tell(A, PRIVATE, "open")).rejects.toThrow("notification.space_refused");
  await postgres.sql(
    database,
    `INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${D}', now(), 'deletion')`,
  );
  await expect(tell(D, PRIVATE, "open")).rejects.toThrow("notification.space_refused");
});

test("each kind of space has words of its own", async () => {
  const sent: (string | undefined)[] = [];
  const store = {
    insertState: async (_user: string, { topic }: { topic?: string }) => (sent.push(topic), "stored" as const),
  };
  const tell = spaceNotices(async () => "user", store);
  for (const type of Object.keys(SPACE_POLICIES)) await tell(A, type, "open");
  expect(new Set(sent).size).toBe(Object.keys(SPACE_POLICIES).length);
});
