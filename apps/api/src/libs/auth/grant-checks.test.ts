// The daily grant checks over a stand-in store and PDS: unreachable servers wait a day and leave their places to
// others, a hanging one is cut at the check's timeout, and one run stops at its budget without counting the cut-off
// check against its PDS.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import type { GrantCheck } from "../atproto/pds/pds-call.ts";
import { createGrantChecks } from "./grant-checks.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const HOUR = 60 * 60 * 1000;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const did = (n: number) => `did:plc:${"a".repeat(22)}${LETTERS[Math.floor(n / 26)]}${LETTERS[n % 26]}` as Did;

function world(answers: (did: Did, signal: AbortSignal) => Promise<GrantCheck>) {
  const asked: Did[] = [];
  const grants: Parameters<typeof createGrantChecks>[0] = {
    notRefreshedSince: async (dids, _olderThanS, limit) => dids.slice(0, limit),
    tried: async () => undefined,
    check: async (one, signal) => {
      asked.push(one);
      return answers(one, signal);
    },
  };
  return { grants, asked };
}

describe("checking live grants", () => {
  test("unreachable servers wait, so the grants behind them are checked on the next run", async () => {
    const unreachable = Array.from({ length: 50 }, (_, i) => did(i));
    const reachable = did(99);
    const { grants, asked } = world(async (one) => (one === reachable ? "live" : "unavailable"));
    let clock = 0;
    const check = createGrantChecks(grants, log, { now: () => clock });
    const members = [...unreachable, reachable];
    await check(members, new AbortController().signal);
    expect(asked).not.toContain(reachable);
    asked.length = 0;
    clock += HOUR;
    await check(members, new AbortController().signal);
    expect(asked).toEqual([reachable]);
  });

  test("a server that keeps failing is asked once a day, never less often", async () => {
    const { grants, asked } = world(async () => "unavailable");
    let clock = 0;
    const check = createGrantChecks(grants, log, { now: () => clock });
    const askedAt: number[] = [];
    for (let hour = 0; hour <= 4 * 24; hour += 1) {
      clock = hour * HOUR;
      asked.length = 0;
      await check([did(1)], new AbortController().signal);
      if (asked.length > 0) askedAt.push(hour);
    }
    expect(askedAt).toEqual([0, 24, 48, 72, 96]);
  });

  test("only an unreachable server waits; a lock timeout or an unexpected answer is asked again next run", async () => {
    const answers: GrantCheck[] = ["lock_timeout", "unexpected"];
    for (const answer of answers) {
      const { grants, asked } = world(async () => answer);
      let clock = 0;
      const check = createGrantChecks(grants, log, { now: () => clock });
      await check([did(1)], new AbortController().signal);
      clock = HOUR;
      await check([did(1)], new AbortController().signal);
      expect(asked).toEqual([did(1), did(1)]);
    }
  });

  test("a hanging server is cut at the check's timeout and the next grant is still checked", async () => {
    const { grants, asked } = world((one, signal) =>
      one === did(1)
        ? new Promise((resolve) => signal.addEventListener("abort", () => resolve("unavailable"), { once: true }))
        : Promise.resolve("live"),
    );
    const check = createGrantChecks(grants, log, { checkTimeoutMs: 20 });
    await check([did(1), did(2)], new AbortController().signal);
    expect(asked).toEqual([did(1), did(2)]);
  });

  test("a server that answers again is checked daily as before, and a refused grant counts", async () => {
    let answer: GrantCheck = "unavailable";
    const { grants, asked } = world(async () => answer);
    let clock = 0;
    const check = createGrantChecks(grants, log, { now: () => clock });
    await check([did(1)], new AbortController().signal);
    clock = 24 * HOUR;
    answer = "live";
    await check([did(1)], new AbortController().signal);
    clock = 25 * HOUR;
    answer = "auth_dead";
    expect(await check([did(1)], new AbortController().signal)).toBe(1);
    expect(asked.length).toBe(3);
  });

  test("a run stops at its budget, and the check it cut short is asked again next run", async () => {
    const { grants, asked } = world(
      (_one, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve("unavailable"), { once: true })),
    );
    const check = createGrantChecks(grants, log, { budgetMs: 20, checkTimeoutMs: 10_000 });
    const started = performance.now();
    await check([did(1), did(2)], new AbortController().signal);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(asked).toEqual([did(1)]);
    await check([did(1), did(2)], new AbortController().signal);
    expect(asked).toEqual([did(1), did(1)]);
  });

  test("a member who signed out is forgotten, and comes back to no wait", async () => {
    const { grants, asked } = world(async () => "unavailable");
    let clock = 0;
    const check = createGrantChecks(grants, log, { now: () => clock });
    await check([did(1)], new AbortController().signal);
    clock = HOUR;
    await check([], new AbortController().signal);
    clock = 2 * HOUR;
    await check([did(1)], new AbortController().signal);
    expect(asked).toEqual([did(1), did(1)]);
  });
});
