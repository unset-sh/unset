// Two copies of the API change whom one member ignores in chat. The homeserver replaces the list whole and takes whatever
// comes last, so the changes take turns, and one that opens chat asks whether it still may once it is its turn. The
// homeserver stands in; the locks are Postgres's. Fails, never skips, without Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Localpart } from "../domains/chat/account.ts";
import type { LockPool } from "../libs/postgres/lock.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { ignoringInTurn } from "./chat-accounts.ts";

const [ME, OTHER] = ["a".repeat(24) as Localpart, "b".repeat(24) as Localpart];

let postgres: TestPostgres;
let copies: readonly [LockPool, LockPool];
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  const copy = async () => ({ pool: await postgres.connectAs(database, "backend", 2), log: silent });
  copies = [await copy(), await copy()];
}, 60_000);
afterAll(() => postgres?.stop());

/** A homeserver whose changes each take until `answer`, and what it was told, in the order it was done. */
function homeserver() {
  const done: string[] = [];
  const [reached, answers] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const ignore = async (_me: Localpart, _others: readonly Localpart[], on: boolean) => {
    reached.resolve();
    await answers.promise;
    done.push(on ? "closed" : "opened");
    return true;
  };
  return { done, ignore, reached: reached.promise, answer: () => answers.resolve() };
}

test("chat that is being opened as a newer block comes is closed again after it", async () => {
  const server = homeserver();
  const [first, second] = copies.map((copy) => ignoringInTurn(server, copy)) as [
    ReturnType<typeof ignoringInTurn>,
    ReturnType<typeof ignoringInTurn>,
  ];
  const opening = first(ME, [OTHER], false, () => Promise.resolve(true));
  await server.reached;
  const closing = second(ME, [OTHER], true);
  await Bun.sleep(200);
  server.answer();
  expect(await Promise.all([opening, closing])).toEqual([true, true]);
  expect(server.done).toEqual(["opened", "closed"]);
});

test("whether chat may be opened is asked once it is that change's turn, and no answer is a no", async () => {
  const server = homeserver();
  server.answer();
  const [first, second] = copies.map((copy) => ignoringInTurn(server, copy)) as [
    ReturnType<typeof ignoringInTurn>,
    ReturnType<typeof ignoringInTurn>,
  ];
  let may = true;
  const slow = Promise.withResolvers<boolean>();
  const asked = Promise.withResolvers<void>();
  const holding = first(ME, [OTHER], false, () => (asked.resolve(), slow.promise));
  await asked.promise;
  const waiting = second(ME, [OTHER], false, () => Promise.resolve(may));
  await Bun.sleep(200);
  may = false;
  slow.resolve(true);
  expect(await Promise.all([holding, waiting])).toEqual([true, false]);
  expect(await first(ME, [OTHER], false, () => Promise.reject(new Error("no database")))).toBe(false);
  expect(server.done).toEqual(["opened"]);
});
