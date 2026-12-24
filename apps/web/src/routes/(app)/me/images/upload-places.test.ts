// upload-places.ts on a clock of its own: who has to go when all places are taken and someone waits, and who never has to.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GRACE_MS, MAX_IN_FLIGHT, MAX_WAITING, MODEST_PACE, PLACE_WAIT_MS } from "./limits.ts";
import { createUploadPlaces, type Place, type UploadPlaces } from "./upload-places.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const staying = new AbortController().signal;
const newPlaces = () => createUploadPlaces({ now: () => Date.now() });

async function took(places: UploadPlaces, member: string): Promise<Place> {
  const place = await places.take(member, staying);
  if (typeof place === "string") throw new Error(place);
  return place;
}
const full = (places: UploadPlaces) =>
  Promise.all(Array.from({ length: MAX_IN_FLIGHT }, (_, at) => took(places, `did:plc:${at}`)));

/** Which of `all` were told to go, by their number, as they are told. */
function toldToGo(all: readonly Place[]): number[] {
  const told: number[] = [];
  for (const [at, place] of all.entries()) void place.tooSlow.then(() => told.push(at));
  return told;
}
/** Each of `all` gets `paces[at]` bytes a second for `ms`. */
async function flow(all: readonly Place[], paces: readonly number[], ms: number) {
  for (let gone = 0; gone < ms; gone += 100) {
    for (const [at, pace] of paces.entries()) if (pace > 0) all[at]?.arrived(pace / 10);
    await vi.advanceTimersByTimeAsync(100);
  }
}

test("with nobody waiting, one that hardly comes keeps its place", async () => {
  const all = await full(newPlaces());
  const told = toldToGo(all);
  await flow(all, [1, 1, 1, 1], 60_000);
  expect(told).toEqual([]);
});

test("the slowest goes for whoever waits, and only one for each", async () => {
  const places = newPlaces();
  const all = await full(places);
  const told = toldToGo(all);
  await flow(all, [30_000, 10_000, 20_000, MODEST_PACE * 2], GRACE_MS);
  const next = places.take("did:plc:next", staying);
  await flow(all, [30_000, 10_000, 20_000, MODEST_PACE * 2], 1_000);
  expect(told).toEqual([1]);
  // Its rest may still be arriving: the place is given on once it is free.
  expect(places.count()).toEqual({ held: MAX_IN_FLIGHT, waiting: 1 });
  all[1]?.release();
  expect(typeof (await next)).toBe("object");
  expect(places.count()).toEqual({ held: MAX_IN_FLIGHT, waiting: 0 });
});

test("a picture has a few seconds to get going", async () => {
  const places = newPlaces();
  const told = toldToGo(await full(places));
  void places.take("did:plc:next", staying);
  await vi.advanceTimersByTimeAsync(GRACE_MS - 300);
  expect(told).toEqual([]);
  await vi.advanceTimersByTimeAsync(600);
  expect(told).toHaveLength(1);
});

test("one that comes at a modest pace, or is whole, never goes; whoever waits is crowded out in the end", async () => {
  const places = newPlaces();
  const all = await full(places);
  const told = toldToGo(all);
  all[3]?.whole();
  const next = places.take("did:plc:next", staying);
  const pace = MODEST_PACE * 1.2;
  await flow(all, [pace, pace, pace, 0], PLACE_WAIT_MS + 100);
  expect(await next).toBe("crowded");
  expect(told).toEqual([]);
});

test("a fast start does not pay for a stop", async () => {
  const places = newPlaces();
  const all = await full(places);
  const told = toldToGo(all);
  const pace = MODEST_PACE * 2;
  await flow(all, [pace, pace, pace, 0], 100);
  await vi.advanceTimersByTimeAsync(100);
  all[3]?.arrived(20_000_000);
  await flow(all, [pace, pace, pace, 0], GRACE_MS + 500);
  void places.take("did:plc:next", staying);
  await vi.advanceTimersByTimeAsync(1);
  expect(told).toEqual([3]);
});

test("a member has one place, or one in line, and may come again after either", async () => {
  const places = newPlaces();
  const all = await full(places);
  expect(await places.take("did:plc:0", staying)).toBe("busy");
  const leaving = new AbortController();
  const next = places.take("did:plc:next", leaving.signal);
  expect(await places.take("did:plc:next", staying)).toBe("busy");
  leaving.abort();
  expect(await next).toBe("crowded");
  expect(places.count()).toEqual({ held: MAX_IN_FLIGHT, waiting: 0 });
  all[0]?.release();
  // Again changes nothing, though the member has another place by now.
  await took(places, "did:plc:0");
  all[0]?.release();
  expect(places.count().held).toBe(MAX_IN_FLIGHT);
  expect(await places.take("did:plc:0", staying)).toBe("busy");
});

test("places go in the order people came, and the line has an end", async () => {
  const places = newPlaces();
  const all = await full(places);
  for (const place of all) place.whole();
  const order: number[] = [];
  const waiting = Array.from({ length: MAX_WAITING }, async (_, at) => {
    if (typeof (await places.take(`did:plc:w${at}`, staying)) === "object") order.push(at);
  });
  expect(await places.take("did:plc:last", staying)).toBe("crowded");
  for (const place of all) place.release();
  await vi.advanceTimersByTimeAsync(PLACE_WAIT_MS);
  await Promise.all(waiting);
  expect(order).toEqual([0, 1, 2, 3]);
});
