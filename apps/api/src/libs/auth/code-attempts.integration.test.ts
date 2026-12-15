// The code lockout's count against the migrated database: attempts sent at once each take their own place, and
// email codes sent at once write one code.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createCodeAttempts, type CodeAttempts } from "./code-attempts.ts";
import { createAuthDatabase } from "./database.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

let postgres: TestPostgres;
let close: () => Promise<void>;
let attempts: CodeAttempts;

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 8,
    connectTimeoutS: 5,
    log,
  });
  close = authDatabase.close;
  attempts = createCodeAttempts(authDatabase);
});

afterAll(async () => {
  await close?.();
  await postgres?.stop();
});

test("forty attempts at once allow ten", async () => {
  const taken = await Promise.all(Array.from({ length: 40 }, () => attempts.reserve("u-burst", 10, 900)));
  expect(taken.filter(Boolean)).toHaveLength(10);
  expect(await attempts.reserve("u-burst", 10, 900)).toBe(false);
});

test("a released attempt is given back and a cleared count starts again", async () => {
  for (let i = 0; i < 10; i++) expect(await attempts.reserve("u-back", 10, 900)).toBe(true);
  await attempts.release("u-back");
  expect(await attempts.reserve("u-back", 10, 900)).toBe(true);
  expect(await attempts.reserve("u-back", 10, 900)).toBe(false);
  await attempts.clear("u-back");
  expect(await attempts.reserve("u-back", 10, 900)).toBe(true);
});

test("a count past its window no longer locks", async () => {
  for (let i = 0; i < 10; i++) await attempts.reserve("u-old", 10, 0);
  expect(await attempts.reserve("u-old", 10, 900)).toBe(true);
});

test("of ten codes sent at once, one is written; the next waits out the gap", async () => {
  const written = await Promise.all(Array.from({ length: 10 }, (_, i) => attempts.replace("k-send", `c${i}`, 600, 60)));
  expect(written.filter(Boolean)).toHaveLength(1);
  expect(await attempts.replace("k-send", "later", 600, 60)).toBe(false);
  expect(await attempts.replace("k-gapless", "a", 600, 0)).toBe(true);
  expect(await attempts.replace("k-gapless", "b", 600, 0)).toBe(true);
});

test("a daily cap counts uses at once and keeps the window its first use started", async () => {
  const taken = await Promise.all(Array.from({ length: 20 }, () => attempts.spend("k-day", 5, 86_400)));
  expect(taken.filter(Boolean)).toHaveLength(5);
  await attempts.refund("k-day");
  expect(await attempts.spend("k-day", 5, 86_400)).toBe(true);
  expect(await attempts.spend("k-day", 5, 86_400)).toBe(false);
  for (let i = 0; i < 5; i++) await attempts.spend("k-gone", 5, 0);
  expect(await attempts.spend("k-gone", 5, 86_400)).toBe(true);
});
