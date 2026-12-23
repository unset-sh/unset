// When the cached answer serves, when the PDS is asked, and what each answer does to the cache and the status.
import { describe, expect, test } from "bun:test";
import {
  cachedStatus,
  createEmailConfirmation,
  EMAIL_RECHECK_S,
  EMAIL_RETRY_S,
  type EmailAnswer,
  type EmailCache,
  type EmailMember,
  holdAfter,
  isFresh,
  statusAfter,
} from "./email.ts";
import type { Did } from "./syntax.ts";

const T0 = Date.parse("2026-12-02T12:00:00.000Z");
const at = (secondsAgo: number) => new Date(T0 - secondsAgo * 1000);
const NEVER: EmailCache = { confirmed: false, checkedAt: null };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const member = (cache: EmailCache, userId = "u1"): EmailMember => ({
  userId,
  did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did,
  cache,
});

function harness(answers: EmailAnswer[], options: { saveFails?: boolean } = {}) {
  let clock = T0;
  const asked: string[] = [];
  const saved: unknown[] = [];
  let failures = 0;
  const confirmation = createEmailConfirmation({
    ask: async (did) => {
      asked.push(did);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("asked once too often");
      return answer;
    },
    save: async (_userId, answer) => {
      if (options.saveFails) throw new Error("down");
      saved.push(answer);
    },
    saveFailed: () => {
      failures += 1;
    },
    now: () => clock,
  });
  return {
    confirmation,
    asked,
    saved,
    failures: () => failures,
    advance: (s: number) => {
      clock += s * 1000;
    },
  };
}

describe("the cached answer", () => {
  test("never answered is unknown, whatever emailVerified holds", () => {
    expect(cachedStatus(NEVER)).toBe("unknown");
    expect(cachedStatus({ confirmed: true, checkedAt: null })).toBe("unknown");
    expect(cachedStatus({ confirmed: true, checkedAt: at(10) })).toBe("confirmed");
    expect(cachedStatus({ confirmed: false, checkedAt: at(10) })).toBe("unconfirmed");
  });

  test("is fresh for the recheck interval, and never when it is from the future", () => {
    expect(EMAIL_RECHECK_S).toBe(900);
    expect(isFresh({ confirmed: true, checkedAt: at(0) }, T0)).toBe(true);
    expect(isFresh({ confirmed: true, checkedAt: at(900) }, T0)).toBe(true);
    expect(isFresh({ confirmed: true, checkedAt: at(901) }, T0)).toBe(false);
    expect(isFresh({ confirmed: true, checkedAt: at(-60) }, T0)).toBe(false);
    expect(isFresh(NEVER, T0)).toBe(false);
  });
});

describe("after asking", () => {
  const confirmed: EmailCache = { confirmed: true, checkedAt: at(2000) };
  test("a real answer wins, a missing scope is unknown, an outage keeps the cache", () => {
    expect(statusAfter("confirmed", NEVER)).toBe("confirmed");
    expect(statusAfter("unconfirmed", confirmed)).toBe("unconfirmed");
    expect(statusAfter("unknown_scope", confirmed)).toBe("unknown");
    expect(statusAfter("unavailable", confirmed)).toBe("confirmed");
    expect(statusAfter("unavailable", NEVER)).toBe("unknown");
    expect(statusAfter("ended", confirmed)).toBe("confirmed");
    expect(statusAfter("ended", NEVER)).toBe("unknown");
  });

  test("holds the next read off after an answer that cannot change soon", () => {
    expect(holdAfter("unknown_scope")).toBe(EMAIL_RECHECK_S);
    expect(holdAfter("unavailable")).toBe(EMAIL_RETRY_S);
    expect(holdAfter("confirmed")).toBeNull();
    expect(holdAfter("ended")).toBe(EMAIL_RETRY_S);
  });
});

describe("createEmailConfirmation", () => {
  test("a fresh cache answers without asking", async () => {
    const h = harness([]);
    const result = await h.confirmation.check(member({ confirmed: false, checkedAt: at(60) }), false);
    expect(result).toEqual({ status: "unconfirmed", asked: null });
    expect(h.asked).toEqual([]);
  });

  test("a stale or empty cache asks and stores a real answer", async () => {
    const h = harness(["confirmed"]);
    const result = await h.confirmation.check(member(NEVER), false);
    expect(result).toEqual({ status: "confirmed", asked: "confirmed" });
    expect(h.saved).toEqual([{ confirmed: true, checkedAt: new Date(T0) }]);
  });

  test("fresh asks whatever the cache says", async () => {
    const h = harness(["unconfirmed"]);
    const result = await h.confirmation.check(member({ confirmed: true, checkedAt: at(1) }), true);
    expect(result).toEqual({ status: "unconfirmed", asked: "unconfirmed" });
    expect(h.saved).toEqual([{ confirmed: false, checkedAt: new Date(T0) }]);
  });

  test("a missing scope empties a cache from an earlier grant, then holds for the interval", async () => {
    const h = harness(["unknown_scope"]);
    const stale = member({ confirmed: false, checkedAt: at(2000) });
    expect(await h.confirmation.check(stale, false)).toEqual({ status: "unconfirmed", asked: null });
    await settle();
    expect(h.saved).toEqual([null]);
    // The next read finds the emptied cache and the hold: no ask.
    expect(await h.confirmation.check(member(NEVER), false)).toEqual({ status: "unknown", asked: null });
    h.advance(EMAIL_RECHECK_S + 1);
    // Asked again once the hold ends; the harness has no answer left, which the check reads as an outage.
    expect(await h.confirmation.check(member(NEVER), false)).toEqual({ status: "unknown", asked: "unavailable" });
    expect(h.asked).toHaveLength(2);
  });

  test("an empty cache with a missing scope writes nothing", async () => {
    const h = harness(["unknown_scope"]);
    await h.confirmation.check(member(NEVER), false);
    expect(h.saved).toEqual([]);
  });

  test("an outage keeps the stale answer and waits a minute before asking again", async () => {
    const h = harness(["unavailable", "confirmed"]);
    const stale = member({ confirmed: true, checkedAt: at(2000) });
    expect(await h.confirmation.check(stale, false)).toEqual({ status: "confirmed", asked: null });
    await settle();
    expect(h.saved).toEqual([]);
    expect(await h.confirmation.check(stale, false)).toEqual({ status: "confirmed", asked: null });
    h.advance(EMAIL_RETRY_S + 1);
    await h.confirmation.check(stale, false);
    await settle();
    expect(h.asked).toHaveLength(2);
    expect(h.saved).toEqual([{ confirmed: true, checkedAt: new Date(T0 + (EMAIL_RETRY_S + 1) * 1000) }]);
  });

  test("a stale cache that once answered is served at once while the PDS is asked behind it", async () => {
    let release: (answer: EmailAnswer) => void = () => undefined;
    const saved: unknown[] = [];
    const confirmation = createEmailConfirmation({
      ask: () => new Promise((resolve) => (release = resolve)),
      save: async (_userId, answer) => void saved.push(answer),
      now: () => T0,
    });
    const stale = member({ confirmed: true, checkedAt: at(2000) });
    expect(await confirmation.check(stale, false)).toEqual({ status: "confirmed", asked: null });
    expect(saved).toEqual([]);
    release("unconfirmed");
    await settle();
    expect(saved).toEqual([{ confirmed: false, checkedAt: new Date(T0) }]);
  });

  test("a background save notice that throws is not an unhandled rejection", async () => {
    const confirmation = createEmailConfirmation({
      ask: async () => "confirmed",
      save: async () => Promise.reject(new Error("down")),
      saveFailed: () => {
        throw new Error("log down");
      },
      now: () => T0,
    });
    expect(await confirmation.check(member({ confirmed: true, checkedAt: at(2000) }), false)).toEqual({
      status: "confirmed",
      asked: null,
    });
    await settle();
  });

  test("an ask that throws is an outage", async () => {
    const h = harness([]);
    expect(await h.confirmation.check(member(NEVER), true)).toEqual({ status: "unknown", asked: "unavailable" });
  });

  test("a member whose grant is gone, with no earlier answer, is unknown, and nothing is written", async () => {
    const h = harness(["ended"]);
    expect(await h.confirmation.check(member(NEVER), false)).toEqual({ status: "unknown", asked: "ended" });
    expect(h.saved).toEqual([]);
  });

  test("giving the grant up does not make an unconfirmed email pass: the last answer stays", async () => {
    const h = harness(["ended", "ended"]);
    const unconfirmed = member({ confirmed: false, checkedAt: at(2000) });
    expect(await h.confirmation.check(unconfirmed, false)).toEqual({ status: "unconfirmed", asked: null });
    await settle();
    expect(await h.confirmation.check(unconfirmed, true)).toEqual({ status: "unconfirmed", asked: "ended" });
    expect(h.saved).toEqual([]);
  });

  test("one read at a time per member: a parallel request serves the cache", async () => {
    const releases: ((answer: EmailAnswer) => void)[] = [];
    const confirmation = createEmailConfirmation({
      ask: () => new Promise((resolve) => releases.push(resolve)),
      save: async () => undefined,
      now: () => T0,
    });
    const first = confirmation.check(member(NEVER), false);
    expect(await confirmation.check(member(NEVER), false)).toEqual({ status: "unknown", asked: null });
    // Another member is not held by it.
    const other = confirmation.check(member(NEVER, "u2"), false);
    expect(releases).toHaveLength(2);
    for (const release of releases) release("confirmed");
    expect((await first).status).toBe("confirmed");
    expect((await other).status).toBe("confirmed");
  });

  test("a failed write still answers, says so, and retries after a minute", async () => {
    const h = harness(["confirmed", "confirmed"], { saveFails: true });
    expect(await h.confirmation.check(member(NEVER), false)).toEqual({ status: "confirmed", asked: "confirmed" });
    expect(h.failures()).toBe(1);
    expect((await h.confirmation.check(member(NEVER), false)).asked).toBeNull();
    h.advance(EMAIL_RETRY_S + 1);
    expect((await h.confirmation.check(member(NEVER), false)).asked).toBe("confirmed");
  });
});
