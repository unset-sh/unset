// How long a read of a private picture may take in all, whatever does not answer: Postgres, asked for the member's server,
// the reads before it, or that server.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { inPlaces } from "./private-reads.ts";

const TIMES = { waitMs: 60, wholeMs: 150 };
const PICTURE = { ok: true, bytes: new Uint8Array([1]) } as const;
const UNAVAILABLE = { ok: false, reason: "unavailable" } as const;
const never = () => new Promise<never>(() => undefined);
const member = (at: number) => `did:plc:${String.fromCodePoint(97 + at).repeat(24)}` as Did;

/** How a read ended, and when. */
async function timed<T>(read: Promise<T>) {
  const began = performance.now();
  return { answer: await read, ms: performance.now() - began };
}

test("a member's server that nobody can name in time ends the read with the wait", async () => {
  const { answer, ms } = await timed(inPlaces(async () => PICTURE, never, TIMES)(member(0), "a", "b"));
  expect(answer).toEqual(UNAVAILABLE);
  expect(ms).toBeLessThan(TIMES.wholeMs);
});

test("a read that waited for its place has only what is left of the whole time", async () => {
  const given: number[] = [];
  const stuck = Promise.withResolvers<typeof PICTURE>();
  const read = inPlaces(
    (ms) => {
      given.push(ms);
      return given.length > 6 ? never() : stuck.promise;
    },
    async () => "pds.example.com",
    TIMES,
  );
  for (let at = 0; at < 6; at += 1) void read(member(0), "a", "b");
  const last = timed(read(member(0), "a", "b"));
  await Bun.sleep(40);
  stuck.resolve(PICTURE);
  const { answer, ms } = await last;
  expect(answer).toEqual(UNAVAILABLE);
  expect(given).toHaveLength(7);
  expect(given[6]).toBeLessThanOrEqual(TIMES.wholeMs - 35);
  expect(ms).toBeGreaterThanOrEqual(TIMES.wholeMs - 5);
  expect(ms).toBeLessThan(TIMES.wholeMs + 60);
});

test("what goes wrong in a read is not taken for a server that is away", async () => {
  const read = inPlaces(
    () => Promise.reject(new Error("a bug")),
    async () => undefined,
    TIMES,
  );
  await expect(read(member(0), "a", "b")).rejects.toThrow("a bug");
});
