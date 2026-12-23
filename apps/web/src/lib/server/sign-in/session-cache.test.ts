import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSessionCache, type SessionAnswer } from "./session-cache.ts";

const ANSWER: SessionAnswer = {
  did: "did:plc:alice",
  expiresAt: "2026-12-16T10:00:00.000Z",
  email: "confirmed",
  legal: null,
};

const END = Date.parse(ANSWER.expiresAt);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: END - 3_600_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

function cache() {
  let time = 0;
  const kept = createSessionCache({ freshMs: 10_000, maxEntries: 2, now: () => time });
  return { kept, wait: (ms: number) => (time += ms) };
}

test("an answer is fresh for ten seconds, then read again", () => {
  const { kept, wait } = cache();
  kept.keep("token-a", ANSWER);
  wait(9_999);
  expect(kept.fresh("token-a")).toEqual(ANSWER);
  wait(1);
  expect(kept.fresh("token-a")).toBeUndefined();
});

test("an answer is not used past the end of its session, however lately it was read", () => {
  const { kept, wait } = cache();
  vi.setSystemTime(END - 2_000);
  kept.keep("token-a", ANSWER);
  wait(1_999);
  vi.setSystemTime(END - 1);
  expect(kept.fresh("token-a")).toEqual(ANSWER);
  wait(1);
  vi.setSystemTime(END);
  expect(kept.fresh("token-a")).toBeUndefined();
});

test("another token never gets this token's answer", () => {
  const { kept } = cache();
  kept.keep("token-a", ANSWER);
  expect(kept.fresh("token-b")).toBeUndefined();
});

test("a forgotten token is read again at once", () => {
  const { kept } = cache();
  kept.keep("token-a", ANSWER);
  kept.forget("token-a");
  expect(kept.fresh("token-a")).toBeUndefined();
});

test("the cookie is sent again only when the session's end moves", () => {
  const { kept, wait } = cache();
  expect(kept.keep("token-a", ANSWER)).toBe(true);
  wait(60_000);
  expect(kept.keep("token-a", ANSWER)).toBe(false);
  expect(kept.keep("token-a", { ...ANSWER, expiresAt: "2026-12-17T10:00:00.000Z" })).toBe(true);
});

test("past its size the oldest token is dropped", () => {
  const { kept } = cache();
  kept.keep("token-a", ANSWER);
  kept.keep("token-b", ANSWER);
  kept.keep("token-c", ANSWER);
  expect(kept.fresh("token-a")).toBeUndefined();
  expect(kept.fresh("token-c")).toEqual(ANSWER);
});
