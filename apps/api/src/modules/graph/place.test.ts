// What a visit leaves for the next one: where it stopped, and which followers' servers it asks again, and when.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { awayFrom, readPlace } from "./place.ts";
import { fail } from "./types.ts";

const [ME, FOLLOWER] = ["a", "b"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [Did, Did];
const START = Date.parse("2026-12-20T12:00:00.000Z");
const HOUR = 60 * 60_000;
const silent = async () => fail("pds_unreachable");
const answers = async () => ({ ok: true, value: "follows" }) as const;
beforeEach(() => void setSystemTime(START));
afterEach(() => void setSystemTime());

describe("the place of a visit", () => {
  test("is none for a visit that finished, and where it stopped for one that did not", () => {
    expect(awayFrom(ME).place()).toBeUndefined();
    const stopped = { cursor: "c1", later: true, unread: false };
    expect(readPlace(ME, awayFrom(ME).place(stopped)).stopped).toEqual(stopped);
  });

  test("holds who is asked again, and names nobody", async () => {
    const away = awayFrom(ME);
    await away.ask(FOLLOWER, silent);
    const place = away.place({ cursor: "c1", later: false, unread: true });
    expect(place).not.toContain("did:");
    const read = readPlace(ME, place);
    expect(read.stopped).toEqual({ cursor: "c1", later: false, unread: true });
    expect(read.away.has(FOLLOWER)).toBe(true);
    expect(read.away.nextMs()).toBe(30_000);
  });

  test.each(["", "c1", "null", "[]", '{"cursor":7,"away":[1]}', '{"away":{"x":"y","z":[1]}}'])(
    "that this version did not write (%p) has the visit begin anew",
    (text) => {
      const { stopped, away } = readPlace(ME, text);
      expect(stopped).toBeUndefined();
      expect(away.nextMs()).toBeNull();
    },
  );
});

describe("a server that did not answer", () => {
  test("goes on doubling when it answers once and then not in the same visit", async () => {
    let place: string | undefined;
    for (const wait of [30_000, 60_000, 120_000]) {
      const { away } = readPlace(ME, place);
      expect((await away.ask(FOLLOWER, answers)).ok).toBe(true);
      expect((await away.ask(FOLLOWER, silent)).ok).toBe(false);
      expect(away.nextMs()).toBe(wait);
      place = away.place();
      setSystemTime(Date.now() + wait);
    }
  });

  test("is forgotten once it answers, whatever it says", async () => {
    for (const answer of [answers, async () => fail("session_ended")]) {
      const before = awayFrom(ME);
      await before.ask(FOLLOWER, silent);
      setSystemTime(Date.now() + 30_000);
      const { away } = readPlace(ME, before.place());
      await away.ask(FOLLOWER, answer);
      expect(away.has(FOLLOWER)).toBe(false);
      expect(away.nextMs()).toBeNull();
      expect(away.place()).toBeUndefined();
    }
  });

  test("whose time came while the inbox was gone through in parts is still asked", async () => {
    const first = awayFrom(ME);
    await first.ask(FOLLOWER, silent);
    setSystemTime(START + 20_000);
    const part = readPlace(ME, first.place());
    const place = part.away.place({ cursor: "c1", later: false, unread: false });
    setSystemTime(START + 50_000);
    const { away } = readPlace(ME, place);
    away.finished();
    expect(away.has(FOLLOWER)).toBe(true);
    expect(away.nextMs()).toBe(1_000);
    // It was due for the whole of the next pass, and nothing had it asked.
    const next = readPlace(ME, away.place()).away;
    next.finished();
    expect(next.has(FOLLOWER)).toBe(false);
  });

  test("is left to the visit itself when there are too many of them", async () => {
    const away = awayFrom(ME);
    for (let n = 0; n < 100; n++) await away.ask(`did:plc:${n}` as Did, silent);
    await away.ask(FOLLOWER, silent);
    expect(away.has("did:plc:99" as Did)).toBe(true);
    expect(away.has(FOLLOWER)).toBe(false);
  });

  test("is asked at once when the clock of the visit before was days ahead", async () => {
    setSystemTime(START + 72 * HOUR);
    const before = awayFrom(ME);
    await before.ask(FOLLOWER, silent);
    setSystemTime(START);
    const { away } = readPlace(ME, before.place());
    expect(away.nextMs()).toBe(1_000);
    expect(await away.ask(FOLLOWER, answers)).toEqual({ ok: true, value: "follows" });
  });

  test("is never left alone for longer than an hour", async () => {
    let place: string | undefined;
    for (let turn = 0; turn < 40; turn++) {
      const { away } = readPlace(ME, place);
      await away.ask(FOLLOWER, silent);
      expect(away.nextMs()).toBeLessThanOrEqual(HOUR);
      place = away.place();
      setSystemTime(Date.now() + HOUR);
    }
  });
});
