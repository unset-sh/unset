// A housekeeping sweep on its schedule, on a real Valkey: it cleans up when the queue is away, goes on after a copy of
// the API was killed in the middle of a pass, and two copies never sweep at once. Fails, never skips, without
// VALKEY_URL and VALKEY_PASSWORD.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { clientOf } from "../libs/valkey/client.ts";
import { Relay } from "../libs/valkey/test-relay.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import { type CleanupAppOptions, startCleanupApp } from "./test-cleanup-app.ts";
import { startProcess, until } from "./test-process.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("cleanup.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);
const EVERY_SECOND = "* * * * * *";
const YEARLY = "0 0 1 1 *";

let prefix: string;
const ends: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  prefix = `cleanup-test-${crypto.randomUUID()}`;
});
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await wipeQueue(valkey, prefix);
}, 30_000);
afterAll(() => valkey.close());

const optionsOf = (more: Partial<CleanupAppOptions>): CleanupAppOptions => ({
  valkey: VALKEY,
  prefix,
  cron: EVERY_SECOND,
  ...more,
});

/** A copy of the API in this process, with the passes it finished. */
function here(sweep: () => Promise<number>, more: Partial<CleanupAppOptions> = {}) {
  const lines: Record<string, unknown>[] = [];
  const app = startCleanupApp(
    optionsOf(more),
    (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    sweep,
  );
  ends.push(app.stop);
  const done = (phase: string) =>
    lines.filter((line) => line.event === "notification.sweep_done" && line.phase === phase).length;
  return { ...app, done };
}

test("with the queue away it cleans up at startup, and on its schedule once the queue is back", async () => {
  const relay = new Relay(VALKEY.url);
  await relay.up();
  ends.push(() => relay.down());
  await relay.down();
  const app = here(async () => 1, { valkey: { ...VALKEY, url: relay.url } });
  await until(() => app.done("startup") === 1);
  expect(app.done("scheduled")).toBe(0);
  await relay.up();
  await until(() => app.done("scheduled") >= 2);
  expect(app.done("startup")).toBe(1);
}, 60_000);

test("a copy killed in the middle of a pass keeps no other from the next ones", async () => {
  const doomed = startProcess("test-cleanup-app.ts", optionsOf({ hangs: true }));
  ends.push(doomed.kill);
  await until(() => doomed.logged("session.sweep_done").length === 2);
  const other = here(async () => 1);
  await until(() => other.done("startup") === 1);
  await doomed.kill();
  await until(() => other.done("scheduled") >= 2);
}, 60_000);

test("two copies never sweep on the schedule at once", async () => {
  let under = 0;
  let most = 0;
  const sweep = async () => {
    under += 1;
    most = Math.max(most, under);
    // Longer than the schedule's second, so the next pass is due while this one is under way.
    await Bun.sleep(1_500);
    under -= 1;
    return 1;
  };
  // A startup pass waits for no other copy, so neither one counts.
  const one = here(sweep);
  await until(() => one.done("scheduled") >= 1);
  most = 0;
  let startup = true;
  const two = here(async () => {
    if (!startup) return sweep();
    startup = false;
    return 0;
  });
  await until(() => two.done("startup") === 1);
  await until(() => one.done("scheduled") + two.done("scheduled") >= 5);
  expect(most).toBe(1);
}, 60_000);

test("a pass that fails is not tried again before the next one is due", async () => {
  let passes = 0;
  const app = here(
    async () => {
      passes += 1;
      if (passes > 1) throw new Error("database away");
      return 1;
    },
    { cron: YEARLY },
  );
  const jobs = (command: string, state: string) => valkey.send(command, [`${prefix}:cleanup:${state}`]);
  await until(async () => passes === 2 && (await jobs("LLEN", "active")) === 0);
  // A retry would wait beside the schedule's next pass.
  expect([await jobs("ZCARD", "delayed"), await jobs("LLEN", "wait"), await jobs("ZCARD", "failed")]).toEqual([
    1, 0, 0,
  ]);
  expect(app.done("startup")).toBe(1);
}, 60_000);

test("a pass that fails at startup leaves the schedule as it is", async () => {
  let passes = 0;
  const app = here(async () => {
    passes += 1;
    if (passes === 1) throw new Error("database away");
    return 1;
  });
  await until(() => app.done("scheduled") >= 2);
  expect(app.done("startup")).toBe(0);
}, 60_000);
