// Normal use fits inside the web process's own limits. The real limiter runs this table on a fake clock as
// hooks.server.ts calls it: each policy gets realistic use, which must pass, and a flood, which must not. Staging and
// production run in socket mode, where the site-wide, per-member and per-client sign-in buckets stay.

import { describe, expect, test } from "vitest";
import { createClientIpResolver, createRateLimiter, type PolicyName } from "../index.ts";
import { policiesFor } from "./policies.ts";

type Request = {
  at: number;
  policy: PolicyName;
  address: string;
  did?: string;
  client?: string | null;
  cost?: number;
};

/** How many of `requests` (in time order) the web process refuses in `mode`. */
function refused(mode: "header" | "socket", requests: readonly Request[]): number {
  let clock = 0;
  const limiter = createRateLimiter(policiesFor(mode), {
    maxKeys: 100_000,
    onError: () => undefined,
    now: () => clock,
  });
  const clientIp = createClientIpResolver(
    {
      TRUSTED_PROXY_MODE: "socket",
      TRUSTED_PROXY_HEADER: "x-forwarded-for",
      TRUSTED_PROXY_CIDRS: [],
      TRUSTED_PROXY_HOPS: 1,
    },
    () => undefined,
  );
  let count = 0;
  for (const request of [...requests].sort((a, b) => a.at - b.at)) {
    clock = request.at;
    const ip = clientIp(new Headers(), request.address);
    // Socket-mode sign-in has no address key. A request that names no client shares the one missing-key bucket.
    const byIp = limiter.consume(
      request.policy,
      {
        ip,
        ...(mode === "socket" && request.policy === "login" ? { client: request.client ?? null } : {}),
      },
      request.cost,
    );
    const byDid =
      byIp.ok && request.did !== undefined ? limiter.consume(request.policy, { did: request.did }, request.cost) : byIp;
    if (!byIp.ok || !byDid.ok) count += 1;
  }
  return count;
}

/** In socket mode every request reaches web from the edge's one address. */
const EDGE = "10.0.0.2";
const member = (n: number) => `did:plc:member${String(n).padStart(4, "0")}`;
const address = (n: number) => `198.51.100.${(n % 250) + 1}`;

/** `count` requests by one member, one every `everyMs`, the first at `from`. */
const paced = (count: number, everyMs: number, make: (at: number) => Request, from = 0): Request[] =>
  Array.from({ length: count }, (_, i) => make(from + i * everyMs));

describe("one member", () => {
  const save = (at: number): Request => ({ at, policy: "profile", address: EDGE, did: member(1) });

  test("saving_the_profile_three_times_fast_then_twenty_more_in_a_minute_passes", () => {
    expect(refused("socket", [...paced(3, 100, save), ...paced(20, 3000, save, 1000)])).toBe(0);
  });

  test("thirty_one_profile_saves_at_once_are_refused_once", () => {
    expect(refused("socket", paced(31, 0, save))).toBe(1);
  });

  test("thirty_plugin_runs_at_once_leave_the_next_profile_save_free_and_a_flood_of_runs_is_refused", () => {
    const run = (at: number): Request => ({ at, policy: "plugins", address: EDGE, did: member(1) });
    expect(refused("socket", [...paced(30, 0, run), save(0)])).toBe(0);
    expect(refused("socket", paced(31, 0, run))).toBe(1);
  });

  test("searching_twice_a_query_for_ten_queries_a_minute_passes_and_a_flood_does_not", () => {
    const search = (at: number): Request => ({ at, policy: "search", address: EDGE, did: member(1) });
    expect(refused("socket", paced(20, 3000, search))).toBe(0);
    expect(refused("socket", paced(21, 0, search))).toBe(1);
  });

  test("twenty_web_searches_a_minute_with_the_six_usual_sources_pass_and_ten_with_twelve", () => {
    const search =
      (cost: number) =>
      (at: number): Request => ({ at, policy: "searchSources", address: EDGE, did: member(1), cost });
    expect(refused("socket", paced(20, 0, search(6)))).toBe(0);
    expect(refused("socket", paced(21, 0, search(6)))).toBe(1);
    expect(refused("socket", paced(10, 0, search(12)))).toBe(0);
    expect(refused("socket", paced(11, 0, search(12)))).toBe(1);
    expect(refused("socket", paced(40, 6000, search(12)))).toBe(0);
  });

  test("asking_one_member_again_after_a_decline_passes_once_then_waits_twelve_hours_other_members_stay_free", () => {
    const pair = (other: number) => `${member(1)} ${member(other)}`;
    const ask = (at: number, other = 2): Request => ({ at, policy: "friendAsk", address: EDGE, did: pair(other) });
    expect(refused("socket", [ask(0), ask(1000), ask(2000), ask(3000, 3)])).toBe(1);
    const halfDay = 12 * 60 * 60 * 1000;
    expect(refused("socket", [ask(0), ask(1000), ask(halfDay - 60_000), ask(halfDay + 1000)])).toBe(1);
  });

  test("a_signed_in_member_clicking_four_times_a_second_passes_and_a_flood_from_behind_the_edge_does_not", () => {
    const click = (at: number): Request => ({ at, policy: "default", address: EDGE, did: member(1) });
    expect(refused("socket", paced(240, 250, click))).toBe(0);
    expect(refused("socket", paced(301, 0, click))).toBe(1);
  });

  test("sending_and_checking_codes_five_a_minute_passes_and_eleven_at_once_do_not", () => {
    const code = (at: number): Request => ({ at, policy: "codes", address: EDGE, did: member(1) });
    expect(refused("socket", paced(20, 12_000, code))).toBe(0);
    expect(refused("socket", paced(11, 0, code))).toBe(1);
  });

  test("founding_five_communities_in_a_day_passes_and_a_sixth_at_once_is_refused", () => {
    const found = (at: number): Request => ({ at, policy: "communities", address: EDGE, did: member(1) });
    expect(refused("socket", paced(5, 3_600_000, found))).toBe(0);
    expect(refused("socket", paced(6, 0, found))).toBe(1);
  });

  test("join_requests_and_settings_edits_spend_neither_foundings_nor_each_other", () => {
    const five = (policy: string) => paced(5, 0, (at): Request => ({ at, policy, address: EDGE, did: member(1) }));
    const all = [...five("communities"), ...five("communityJoins"), ...five("communitySettings")];
    expect(refused("socket", all)).toBe(0);
    for (const policy of ["communities", "communityJoins", "communitySettings"])
      expect(refused("socket", [...all, { at: 0, policy, address: EDGE, did: member(1) }])).toBe(1);
  });

  test("signing_out_eleven_browsers_at_once_passes_and_leaves_codes_free", () => {
    const change = (at: number): Request => ({ at, policy: "security", address: EDGE, did: member(1) });
    const code = (at: number): Request => ({ at, policy: "codes", address: EDGE, did: member(1) });
    expect(refused("socket", [...paced(30, 0, change), ...paced(10, 0, code)])).toBe(0);
    expect(refused("socket", paced(31, 0, change))).toBe(1);
  });

  test("clicking_four_times_a_second_for_a_minute_passes_with_addresses_seen", () => {
    // When a trusted edge supplies client addresses, the per-address bucket holds (60 at once, 5 a second).
    const click = (at: number): Request => ({ at, policy: "default", address: address(1) });
    expect(refused("header", paced(240, 250, click))).toBe(0);
    expect(refused("header", paced(61, 0, click))).toBe(1);
  });
});

describe("the whole site behind the edge", () => {
  // The site-wide default bucket, shared by every member: 30000 at once, 500 a second.
  // These tests state its size in members.
  const browsing = (members: number, seconds: number): Request[] =>
    Array.from({ length: members }, (_, n) =>
      paced(seconds / 2, 2000, (at) => ({ at, policy: "default", address: EDGE }), (n * 2000) / members),
    ).flat();

  test("many_members_searching_at_once_ask_engines_no_more_than_thirty_times_a_second", () => {
    const flood = paced(600, 100, (at): Request => ({
      at,
      policy: "searchSources",
      address: EDGE,
      did: member(at / 100),
      cost: 12,
    }));
    // A minute of ten searches a second: 300 sources at once and 30 a second allow 174 searches of twelve.
    expect(600 - refused("socket", flood)).toBeLessThan(176);
  });

  test("a_thousand_members_each_clicking_every_two_seconds_for_five_minutes_pass", () => {
    expect(refused("socket", browsing(1000, 300))).toBe(0);
  });

  test("two_thousand_members_each_clicking_every_two_seconds_are_refused_within_two_minutes", () => {
    expect(refused("socket", browsing(2000, 120))).toBeGreaterThan(0);
  });

  test("three_hundred_members_signing_in_within_one_minute_pass", () => {
    // POST /login and the callback both count under `login`. Each browser has its own cookie (10 at once, 10 a
    // minute). The shared ceiling is 600 at once and 10 a second.
    const signIns = Array.from({ length: 300 }, (_, n) => [
      { at: n * 200, policy: "login" as const, address: EDGE, client: `member-${n}` },
      { at: n * 200 + 3000, policy: "login" as const, address: EDGE, client: `member-${n}` },
    ]).flat();
    expect(refused("socket", signIns)).toBe(0);
  });

  test("two_sign_in_clients_do_not_share_a_bucket", () => {
    const one = paced(11, 0, (at) => ({ at, policy: "login", address: EDGE, client: "browser-a" }));
    expect(refused("socket", one)).toBe(1);
    const other = { at: 0, policy: "login" as const, address: EDGE, client: "browser-b" };
    expect(refused("socket", [...one, other])).toBe(1);
  });

  test("one_sign_in_client_is_limited_without_emptying_the_ceiling", () => {
    // 10 a second is the ceiling's refill: one client at that rate for a minute would hold the shared bucket empty
    // if every request took a token. Their own bucket stops them, and other browsers can still sign in.
    const one = paced(600, 100, (at) => ({ at, policy: "login", address: EDGE, client: "browser-a" }));
    const refusedOne = refused("socket", one);
    expect(refusedOne).toBeGreaterThan(500);
    const others = Array.from({ length: 30 }, (_, n) => ({
      at: 60_000,
      policy: "login" as const,
      address: EDGE,
      client: `other-${n}`,
    }));
    expect(refused("socket", [...one, ...others])).toBe(refusedOne);
  });

  test("omitting_the_login_key_does_not_open_a_fresh_bucket_per_request", () => {
    const omitted = paced(11, 0, (at) => ({ at, policy: "login", address: EDGE, client: null }));
    expect(refused("socket", omitted)).toBe(1);
    const named = { at: 0, policy: "login" as const, address: EDGE, client: "browser-a" };
    expect(refused("socket", [...omitted, named])).toBe(1);
  });

  test("sign_in_keys_are_handed_out_for_three_hundred_sign_ins_a_minute_and_no_faster", () => {
    const keys = (count: number, everyMs: number) =>
      paced(count, everyMs, (at) => ({ at, policy: "loginKey", address: EDGE }));
    expect(refused("socket", keys(300, 200))).toBe(0);
    expect(refused("socket", keys(301, 0))).toBe(1);
  });

  test("a_sign_in_flood_past_the_ceiling_is_refused", () => {
    expect(
      refused(
        "socket",
        Array.from({ length: 601 }, (_, n) => ({
          at: 0,
          policy: "login" as const,
          address: EDGE,
          client: `flood-${n}`,
        })),
      ),
    ).toBe(1);
  });

  test("a_page_flood_past_the_ceiling_is_refused", () => {
    expect(
      refused(
        "socket",
        paced(30_001, 0, (at) => ({ at, policy: "default", address: EDGE })),
      ),
    ).toBe(1);
  });
});
