// Whose reports count against what: visitors share one limit for the whole site, which a flood can empty, and a member's
// report never waits for it. The real limiter with the tables of both modes, asked as the gate (hooks.server.ts) asks it.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { policiesFor } from "#lib/server/http/limits/policies.ts";
import { limitFor } from "#lib/server/http/policy.ts";
import { policyOf } from "#lib/server/http/routes.ts";
import { createClientIpResolver, createRateLimiter } from "#lib/server/http/index.ts";

const sent = vi.hoisted(() => ({ services: {}, by: [] as string[] }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => sent.services }));
const { actions } = await import("./+page.server.ts");

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const ipOf = createClientIpResolver(
  {
    TRUSTED_PROXY_MODE: "socket",
    TRUSTED_PROXY_HEADER: "x-forwarded-for",
    TRUSTED_PROXY_CIDRS: [],
    TRUSTED_PROXY_HOPS: 1,
  },
  () => undefined,
);

describe.each(["header", "socket"] as const)("reports in %s mode", (mode) => {
  let limiter: ReturnType<typeof createRateLimiter>;
  beforeEach(() => {
    limiter = createRateLimiter(policiesFor(mode), { maxKeys: 100_000, onError: () => undefined, now: () => 0 });
    sent.by = [];
    const taken = (by: string) => async () => (sent.by.push(by), { ok: true });
    sent.services = { limiter, accounts: { report: taken("member"), visitorReport: taken("visitor") } };
  });

  /** One report from `address`, through the gate's limits and the form's action: the status it is answered. */
  async function report(address: string, member?: { did: string; token: string }): Promise<number> {
    const url = new URL("https://unset.test/report");
    const policy = policyOf("/report");
    if (policy === undefined) throw new Error("no policy");
    const limit = limitFor("POST", url, policy);
    const ip = ipOf(new Headers(), mode === "header" ? address : "10.0.0.2");
    if (!limiter.consume(limit, { ip }).ok) return 429;
    if (member !== undefined && !limiter.consume(limit, { did: member.did }).ok) return 429;
    const body = new URLSearchParams({ subject: OTHER, reason: "spam", details: "", contact: "" });
    const answer = await actions.default({
      request: new Request(url, { method: "POST", body }),
      cookies: {},
      locals: { member, clientIp: mode === "header" ? ip : null, deadline: AbortSignal.timeout(5_000) },
    } as never);
    return "status" in answer ? Number(answer.status) : 200;
  }
  const flood = async () => {
    const answers: number[] = [];
    for (let i = 0; i < 65; i += 1) answers.push(await report(`198.51.${i}.7`));
    return answers;
  };

  test("a flood of visitors' reports stops at the site's limit, and a member's report still goes through", async () => {
    const answers = await flood();
    expect(answers.filter((status) => status === 200)).toHaveLength(60);
    expect(answers.slice(60)).toEqual([429, 429, 429, 429, 429]);
    expect(await report("203.0.113.9", { did: DID, token: "token" })).toBe(200);
    expect(sent.by.filter((by) => by === "member")).toHaveLength(1);
  });

  test("one member sends no more than their own limit", async () => {
    const answers: number[] = [];
    for (let i = 0; i < 31; i += 1) answers.push(await report("203.0.113.9", { did: DID, token: "token" }));
    expect(answers.indexOf(429)).toBe(30);
  });
});

test("one address sends five visitors' reports at once", async () => {
  const limiter = createRateLimiter(policiesFor("header"), { maxKeys: 10, onError: () => undefined, now: () => 0 });
  const ip = ipOf(new Headers(), "203.0.113.9");
  const taken = Array.from({ length: 6 }, () => limiter.consume("visitorReport", { ip }).ok);
  expect(taken).toEqual([true, true, true, true, true, false]);
});
