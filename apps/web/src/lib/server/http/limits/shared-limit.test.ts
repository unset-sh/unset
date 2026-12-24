// The limiter across copies of web (shared-limit.ts) against a stand-in store: per-address and per-member buckets go to
// the store under names that hold no address or DID, the site-wide ceiling stays in the process, and a store that
// fails leaves the process limiting from its own memory.
import { describe, expect, test } from "vitest";
import { ClientIp } from "../client-ip.ts";
import { policiesFor } from "./policies.ts";
import type { PolicyTable } from "./policy.ts";
import { createRateLimiter, type RateVerdict } from "./rate-limit.ts";
import { ceilingsOf, createLimiter, type SharedBucket } from "./shared-limit.ts";

const TABLE: PolicyTable = {
  default: [
    { capacity: 2, refillPerSec: 1, scope: "ip" },
    { capacity: 3, refillPerSec: 1, scope: "global" },
  ],
  login: [{ capacity: 2, refillPerSec: 1, scope: "ip" }],
  profile: [
    { capacity: 100, refillPerSec: 1, scope: "ip" },
    { capacity: 1, refillPerSec: 1, scope: "did" },
  ],
};
const SITE = { capacity: 3, refillPerSec: 1, scope: "global" } as const;
const KEY = new Uint8Array(32).fill(7);
const ip = (text: string) => ClientIp.parse(text);

/** A store that counts like the real one, records what it was asked, and can be made to fail. */
function store() {
  const tokens = new Map<string, number>();
  const asked: SharedBucket[] = [];
  let down = false;
  return {
    asked,
    fail: (value: boolean) => {
      down = value;
    },
    buckets: {
      async take(bucket: SharedBucket, cost: number): Promise<RateVerdict> {
        asked.push(bucket);
        if (down) throw new Error("down");
        const left = tokens.get(bucket.key) ?? bucket.capacity;
        if (left < cost) return { ok: false, retryAfterS: 1 };
        tokens.set(bucket.key, left - cost);
        return { ok: true };
      },
    },
  };
}

function setup(options: { shared?: ReturnType<typeof store>; now?: () => number } = {}) {
  let down = 0;
  const local = (table: PolicyTable) => createRateLimiter(table, { maxKeys: 1000, onError: () => {}, now: () => 0 });
  const limiter = createLimiter(TABLE, {
    local: local(TABLE),
    ceilings: local(ceilingsOf(TABLE)),
    ...(options.shared ? { shared: { buckets: options.shared.buckets, key: KEY } } : {}),
    onSharedDown: () => {
      down += 1;
    },
    ...(options.now ? { now: options.now } : {}),
  });
  return { limiter, down: () => down };
}

describe("shared limits", () => {
  test("without_a_store_the_process_limits_alone", async () => {
    const { limiter } = setup();
    expect(await limiter.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect(await limiter.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect((await limiter.consume("login", { ip: ip("9.9.9.9") })).ok).toBe(false);
  });

  test("two_copies_share_one_count", async () => {
    const shared = store();
    const one = setup({ shared }).limiter;
    const two = setup({ shared }).limiter;
    expect(await one.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect(await two.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect((await one.consume("login", { ip: ip("9.9.9.9") })).ok).toBe(false);
    expect((await two.consume("login", { ip: ip("9.9.9.9") })).ok).toBe(false);
  });

  test("bucket_names_hold_no_address_or_did", async () => {
    const shared = store();
    const { limiter } = setup({ shared });
    await limiter.consume("profile", { ip: ip("203.0.113.9") });
    await limiter.consume("profile", { did: "did:plc:abc123" });
    const names = shared.asked.map((b) => b.key);
    expect(names).toHaveLength(2);
    for (const name of names) {
      expect(name).toMatch(/^rl:profile#[0-9]+:(ip|did):[\w-]{22}$/);
      expect(name).not.toContain("203.0.113");
      expect(name).not.toContain("abc123");
    }
  });

  test("the_site_ceiling_stays_in_the_process", async () => {
    const shared = store();
    const { limiter } = setup({ shared });
    const results = [];
    for (const address of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"])
      results.push((await limiter.consume("default", { ip: ip(address) })).ok);
    expect(results).toEqual([true, true, true, false]);
    expect(shared.asked.every((b) => !b.key.endsWith(":g"))).toBe(true);
  });

  test("a_store_that_fails_falls_back_to_process_memory_and_says_so", async () => {
    const shared = store();
    shared.fail(true);
    const { limiter, down } = setup({ shared });
    expect(await limiter.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect(await limiter.consume("login", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect((await limiter.consume("login", { ip: ip("9.9.9.9") })).ok).toBe(false);
    expect(down()).toBe(3);
  });

  test("a_costly_request_takes_its_cost_from_the_store_the_site_ceiling_and_process_memory", async () => {
    const visitor = { ip: ip("9.9.9.9") };
    expect((await setup({ shared: store() }).limiter.consume("login", visitor, 3)).ok).toBe(false);
    const wide: PolicyTable = {
      default: [{ capacity: 9, refillPerSec: 1, scope: "ip" }, SITE],
    };
    const memory = (table: PolicyTable) => createRateLimiter(table, { maxKeys: 10, onError: () => {}, now: () => 0 });
    const limiter = createLimiter(wide, {
      local: memory(wide),
      ceilings: memory(ceilingsOf(wide)),
      shared: { buckets: store().buckets, key: KEY },
      onSharedDown: () => expect.unreachable(),
    });
    expect(await limiter.consume("default", visitor, 2)).toEqual({ ok: true });
    expect((await limiter.consume("default", visitor, 2)).ok).toBe(false);
    const failing = store();
    failing.fail(true);
    expect((await setup({ shared: failing }).limiter.consume("login", visitor, 3)).ok).toBe(false);
    expect((await setup().limiter.consume("login", visitor, 3)).ok).toBe(false);
  });

  test("a_new_day_names_new_buckets", async () => {
    let clock = Date.UTC(2026, 10, 26, 23, 59);
    const shared = store();
    const { limiter } = setup({ shared, now: () => clock });
    await limiter.consume("login", { ip: ip("9.9.9.9") });
    clock += 2 * 60_000;
    await limiter.consume("login", { ip: ip("9.9.9.9") });
    const [first, second] = shared.asked.map((asked) => asked.key);
    expect(first).not.toBe(second);
  });

  test("a_policy_with_nothing_to_share_still_meets_the_site_ceiling_and_asks_no_store", async () => {
    const shared = store();
    shared.fail(true);
    const table: PolicyTable = {
      default: [SITE],
      mint: [{ capacity: 1, refillPerSec: 1, scope: "global" }],
    };
    const memory = () => createRateLimiter(table, { maxKeys: 10, onError: () => {}, now: () => 0 });
    const limiter = createLimiter(table, {
      local: memory(),
      ceilings: memory(),
      shared: { buckets: shared.buckets, key: KEY },
      onSharedDown: () => expect.unreachable(),
    });
    expect(await limiter.consume("mint", { ip: ip("9.9.9.9") })).toEqual({ ok: true });
    expect((await limiter.consume("mint", { ip: ip("9.9.9.9") })).ok).toBe(false);
    expect(shared.asked).toEqual([]);
  });

  test("a_policy_with_two_shared_buckets_for_one_request_stops_the_start", () => {
    const table: PolicyTable = {
      default: [SITE],
      login: [
        { capacity: 2, refillPerSec: 1, scope: "ip" },
        { capacity: 2, refillPerSec: 1, scope: "client" },
      ],
    };
    const memory = createRateLimiter(table, { maxKeys: 10, onError: () => {} });
    expect(() => createLimiter(table, { local: memory, ceilings: memory, onSharedDown: () => {} })).toThrow("login");
  });

  test("the_tables_web_runs_with_start_in_both_proxy_modes", () => {
    for (const mode of ["header", "socket"] as const) {
      const table = policiesFor(mode);
      const memory = createRateLimiter(table, { maxKeys: 10, onError: () => {} });
      expect(() => createLimiter(table, { local: memory, ceilings: memory, onSharedDown: () => {} })).not.toThrow();
    }
  });

  test("an_unknown_policy_is_a_bug", async () => {
    const { limiter } = setup({ shared: store() });
    await expect(limiter.consume("nope", { ip: ip("9.9.9.9") })).rejects.toThrow("unknown rate-limit policy");
  });
});
