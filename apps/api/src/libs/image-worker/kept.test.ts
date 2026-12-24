import { expect, test } from "bun:test";
import type { ImageConverter } from "../../modules/image/upload.ts";
import { keepConversions } from "./kept.ts";

const SOURCE = "did:plc:one";

const file = (name: number) => new Uint8Array([name]);

/** A worker whose WebP is 10,000 bytes, and the files it was given. */
function worker(answer?: Awaited<ReturnType<ImageConverter>>) {
  const given: number[] = [];
  const convert: ImageConverter = async ([name = 0]) => {
    given.push(name);
    const image = { webp: new Uint8Array(10_000).fill(name), width: 1, height: 1 };
    return answer ?? { ok: true, image, pdqs: [{ hash: "0".repeat(64), quality: 0 }] };
  };
  return { given, convert };
}

test("past its memory, the file read longest ago is converted again and the others are not", async () => {
  const { given, convert } = worker();
  const converted = keepConversions(convert, { most: 25_000 });
  for (const name of [1, 2, 1, 3]) await converted(file(name), SOURCE);
  expect(given).toEqual([1, 2, 3]);
  for (const name of [1, 3]) await converted(file(name), SOURCE);
  expect(given).toEqual([1, 2, 3]);
  const again = await converted(file(2), SOURCE);
  expect(given).toEqual([1, 2, 3, 2]);
  expect(again.ok && again.image.webp[0]).toBe(2);
});

test("a file larger than the memory is answered and not kept", async () => {
  const { given, convert } = worker();
  const converted = keepConversions(convert, { most: 5_000 });
  for (let at = 0; at < 2; at += 1) expect((await converted(file(1), SOURCE)).ok).toBe(true);
  expect(given).toEqual([1, 1]);
});

test("a file the worker cannot read is given to it once an hour, however often it is read", async () => {
  const { given, convert } = worker({ ok: false, code: "unreadable" });
  let minutes = 0;
  const converted = keepConversions(convert, { now: () => minutes * 60_000 });
  for (; minutes < 60; minutes += 10)
    expect(await converted(file(1), SOURCE)).toEqual({ ok: false, code: "unreadable" });
  expect(given).toEqual([1]);
  await converted(file(1), SOURCE);
  expect(given).toEqual([1, 1]);
});

test("a file it converted is not given to it again a day later", async () => {
  const { given, convert } = worker();
  let hours = 0;
  const converted = keepConversions(convert, { now: () => hours * 3_600_000 });
  for (; hours <= 24; hours += 12) await converted(file(1), SOURCE);
  expect(given).toEqual([1]);
});

test("a worker that fails is asked again", async () => {
  let calls = 0;
  const converted = keepConversions(async () => {
    calls += 1;
    throw new Error("down");
  });
  for (let at = 0; at < 2; at += 1) await converted(file(1), SOURCE).then(undefined, () => undefined);
  expect(calls).toBe(2);
});

/** A worker that holds each file until it is released, and which files it has now and has had. */
function holding() {
  const now = new Map<number, () => void>();
  const had: number[] = [];
  let most = 0;
  const convert: ImageConverter = async ([name = 0]) => {
    had.push(name);
    const { promise, resolve } = Promise.withResolvers<void>();
    now.set(name, resolve);
    most = Math.max(most, now.size);
    await promise;
    now.delete(name);
    return { ok: false, code: "unreadable" };
  };
  return { convert, now, had, most: () => most };
}
const until = async (done: () => boolean) => {
  for (let tries = 0; !done() && tries < 500; tries += 1) await Bun.sleep(2);
  expect(done()).toBe(true);
};

test("different files are converted one at a time, in the order they came", async () => {
  const { convert, now, had, most } = holding();
  const converted = keepConversions(convert);
  const reads = [1, 2, 3, 4].map((name) => converted(file(name), `did:plc:${name}`));
  for (const name of [1, 2, 3, 4]) {
    await until(() => now.has(name));
    now.get(name)?.();
  }
  await Promise.all(reads);
  expect([had, most()]).toEqual([[1, 2, 3, 4], 1]);
});

test("one source waits with one file, and another source's is next", async () => {
  const { convert, now, had } = holding();
  const converted = keepConversions(convert);
  const first = converted(file(1), "did:plc:a");
  expect(await converted(file(2), "did:plc:a")).toEqual({ ok: false, code: "busy" });
  const other = converted(file(3), "did:plc:b");
  await until(() => now.has(1));
  now.get(1)?.();
  await until(() => now.has(3));
  now.get(3)?.();
  await Promise.all([first, other]);
  expect(had).toEqual([1, 3]);
});

test("past the files that may wait, and past the wait, a read is answered busy and asked again later", async () => {
  const { convert, now, had } = holding();
  const converted = keepConversions(convert, { waiting: 2, waitMs: 30 });
  const first = converted(file(1), "did:plc:a");
  const second = converted(file(2), "did:plc:b");
  expect(await converted(file(3), "did:plc:c")).toEqual({ ok: false, code: "busy" });
  expect(await second).toEqual({ ok: false, code: "busy" });
  now.get(1)?.();
  await first;
  const again = converted(file(2), "did:plc:b");
  await until(() => now.has(2));
  now.get(2)?.();
  await again;
  expect(had).toEqual([1, 2]);
});

test("a file the worker fails on is left alone for a minute, and one it had no place for is not", async () => {
  let at = 0;
  for (const [code, calls] of [
    ["unavailable", 1],
    ["busy", 2],
  ] as const) {
    const { given, convert } = worker({ ok: false, code });
    const converted = keepConversions(convert, { now: () => at });
    for (let time = 0; time < 2; time += 1) expect(await converted(file(1), SOURCE)).toEqual({ ok: false, code });
    expect(given).toHaveLength(calls);
    at += 60_000;
    await converted(file(1), SOURCE);
    expect(given).toHaveLength(calls + 1);
  }
});

/** A line in front of `holding()`, on a clock of its own: `spend` gives an account's file `ms` of the worker's time. */
function queue(options: { waiting?: number; settled?: (source: string) => Promise<boolean> } = {}) {
  const held = holding();
  const clock = { at: 0 };
  const converted = keepConversions(held.convert, { ...options, now: () => clock.at });
  let name = 100;
  const spend = async (source: string, ms: number) => {
    const mine = (name += 1);
    const read = converted(file(mine), source);
    await until(() => held.now.has(mine));
    clock.at += ms;
    held.now.get(mine)?.();
    await read;
  };
  const finish = async (mine: number) => {
    await until(() => held.now.has(mine));
    held.now.get(mine)?.();
  };
  return { ...held, clock, converted, spend, finish };
}

test("of those who wait, the account that used the worker least goes first", async () => {
  const { had, converted, spend, finish } = queue();
  await spend("did:plc:heavy", 4_000);
  await spend("did:plc:some", 500);
  const reads = [
    converted(file(1), "did:plc:first"),
    converted(file(2), "did:plc:heavy"),
    converted(file(3), "did:plc:some"),
    converted(file(4), "did:plc:new"),
  ];
  for (const name of [1, 4, 3, 2]) await finish(name);
  await Promise.all(reads);
  expect(had.slice(2)).toEqual([1, 4, 3, 2]);
});

test("a full line sends away its heaviest account for one that used less, and never one that used no more", async () => {
  const { converted, spend, finish } = queue({ waiting: 3 });
  await spend("did:plc:heavy", 4_000);
  await spend("did:plc:some", 500);
  const running = converted(file(1), "did:plc:heavy2");
  const some = converted(file(2), "did:plc:some");
  const heavy = converted(file(3), "did:plc:heavy");
  const fresh = converted(file(4), "did:plc:new");
  expect(await heavy).toEqual({ ok: false, code: "busy" });
  expect(await converted(file(5), "did:plc:heavy")).toEqual({ ok: false, code: "busy" });
  for (const name of [1, 4, 2]) await finish(name);
  for (const read of [running, some, fresh]) expect(await read).toEqual({ ok: false, code: "unreadable" });
});

test("what an account used is forgotten with time", async () => {
  const { had, clock, converted, spend, finish } = queue();
  await spend("did:plc:heavy", 4_000);
  clock.at += 3 * 60 * 60_000;
  await spend("did:plc:some", 500);
  const reads = [
    converted(file(1), "did:plc:first"),
    converted(file(2), "did:plc:some"),
    converted(file(3), "did:plc:heavy"),
  ];
  for (const name of [1, 3, 2]) await finish(name);
  await Promise.all(reads);
  expect(had.slice(2)).toEqual([1, 3, 2]);
});

test("accounts that are not settled share the turns with the settled ones as one, however many they are", async () => {
  const settled = async (source: string) => source.startsWith("did:plc:old");
  const { had, converted, spend, finish } = queue({ settled });
  for (const name of ["a", "b", "c"]) await spend(`did:plc:new-${name}`, 1_000);
  await spend("did:plc:old-heavy", 2_000);
  const reads = [
    converted(file(1), "did:plc:old-first"),
    converted(file(2), "did:plc:new-d"),
    converted(file(3), "did:plc:new-a"),
    converted(file(4), "did:plc:old-heavy"),
    converted(file(5), "did:plc:old-light"),
  ];
  // The new ones together used more than the settled ones, so theirs come last, and each side by its own use.
  for (const name of [1, 5, 4, 2, 3]) await finish(name);
  await Promise.all(reads);
  expect(had.slice(4)).toEqual([1, 5, 4, 2, 3]);
});

test("a full line of new accounts makes room for a settled one, and not the other way round", async () => {
  const settled = async (source: string) => source.startsWith("did:plc:old");
  const { converted, spend, finish } = queue({ waiting: 3, settled });
  await spend("did:plc:new-a", 4_000);
  await spend("did:plc:old-a", 500);
  const running = converted(file(1), "did:plc:new-b");
  const kept = converted(file(2), "did:plc:new-c");
  const sent = converted(file(3), "did:plc:new-a");
  const old = converted(file(4), "did:plc:old-a");
  expect(await sent).toEqual({ ok: false, code: "busy" });
  expect(await converted(file(5), "did:plc:new-a")).toEqual({ ok: false, code: "busy" });
  for (const name of [1, 4, 2]) await finish(name);
  for (const read of [running, old, kept]) expect(await read).toEqual({ ok: false, code: "unreadable" });
});
