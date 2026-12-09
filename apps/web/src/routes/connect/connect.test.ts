// The consent page over a stand-in backend: a visitor signs in first with the request kept, a member sees the agent's
// request, and an answer returns the browser to the agent only at an address it may go to.
import { isActionFailure, isHttpError, isRedirect } from "@sveltejs/kit";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Accounts } from "#lib/server/accounts/index.ts";

const TOKEN = "s".repeat(32);
const QUERY = "client_id=https%3A%2F%2Fagent.example%2Fc.json&scope=profile.read&exp=1&sig=abc";

let asked: Awaited<ReturnType<Accounts["agentRequest"]>>;
let consented: Awaited<ReturnType<Accounts["agentConsent"]>>;
const answers: boolean[] = [];

vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      agentRequest: async () => asked,
      agentConsent: async (_t: string, _d: AbortSignal, _q: string, accept: boolean) => {
        answers.push(accept);
        return consented;
      },
    },
  }),
}));

const { load, actions } = await import("./+page.server.ts");

function event(url: string, member: boolean, init?: RequestInit, cookie = "") {
  const set: Record<string, string> = {};
  const dropped: string[] = [];
  return {
    set,
    dropped,
    event: {
      url: new URL(url),
      request: new Request(url, { ...init, headers: { cookie } }),
      locals: { deadline: AbortSignal.timeout(5_000), ...(member ? { member: { token: TOKEN } } : {}) },
      cookies: {
        set: (name: string, value: string) => (set[name] = value),
        delete: (name: string) => dropped.push(name),
      },
      setHeaders: () => undefined,
    },
  };
}

const run = (fn: (event: never) => unknown, e: unknown) =>
  Promise.resolve()
    .then(() => fn(e as never))
    .catch((thrown: unknown) => thrown);

beforeEach(() => {
  answers.length = 0;
  asked = {
    ok: true,
    request: {
      client: { id: "https://agent.example/c.json", name: "Agent" },
      scopes: ["profile.read", "offline_access"],
      returnTo: "http://127.0.0.1:3334/callback",
    },
  };
  consented = { ok: true, url: "http://127.0.0.1:3334/callback?code=x" };
});

describe("the consent page", () => {
  test("a visitor signs in first, and the request waits in a cookie", async () => {
    const { event: e, set } = event(`https://unset.test/connect?${QUERY}`, false);
    const outcome = await run(load as never, e);
    expect(isRedirect(outcome) && outcome.location).toBe("/login");
    expect(set["__Host-login_next"]).toBe("/connect");
    expect(Buffer.from(set["__Host-agent_request"] ?? "", "base64url").toString()).toBe(QUERY);
  });

  test("after sign-in the member sees the request kept in the cookie, in plain sentences", async () => {
    const cookie = `__Host-agent_request=${Buffer.from(QUERY).toString("base64url")}`;
    const { event: e } = event("https://unset.test/connect", true, undefined, cookie);
    expect(await run(load as never, e)).toEqual({
      query: QUERY,
      name: "Agent",
      host: "agent.example",
      returnsTo: "127.0.0.1:3334",
      abilities: ["See your page as the public sees it.", "Keep this access without asking you again."],
    });
  });

  test("a request that would return the browser somewhere unsafe is never shown", async () => {
    asked = { ok: true, request: { client: { id: "c" }, scopes: ["profile.read"], returnTo: "javascript:alert(1)" } };
    const refused = await run(load as never, event(`https://unset.test/connect?${QUERY}`, true).event);
    expect(isHttpError(refused) && refused.status).toBe(400);
  });

  test("no request, or one the server refuses, is an error page", async () => {
    expect(isHttpError(await run(load as never, event("https://unset.test/connect", true).event))).toBe(true);
    asked = { ok: false, code: "agents.expired" };
    const refused = await run(load as never, event(`https://unset.test/connect?${QUERY}`, true).event);
    expect(isHttpError(refused) && refused.status).toBe(400);
  });

  test("allowing returns the browser to the agent and drops the kept request", async () => {
    const body = new URLSearchParams({ oauth_query: QUERY, answer: "allow" });
    const { event: e, dropped } = event("https://unset.test/connect", true, { method: "POST", body });
    expect(await run(actions.default as never, e)).toEqual({
      allowed: true,
      target: "http://127.0.0.1:3334/callback?code=x",
      host: "127.0.0.1:3334",
    });
    expect(answers).toEqual([true]);
    expect(dropped).toEqual(["__Host-agent_request"]);
  });

  test("refusing is recorded as no", async () => {
    const body = new URLSearchParams({ oauth_query: QUERY, answer: "refuse" });
    await run(actions.default as never, event("https://unset.test/connect", true, { method: "POST", body }).event);
    expect(answers).toEqual([false]);
  });

  test("an answer that would send the browser to script is refused", async () => {
    consented = { ok: true, url: "javascript:alert(1)" };
    const body = new URLSearchParams({ oauth_query: QUERY, answer: "allow" });
    const outcome = await run(
      actions.default as never,
      event("https://unset.test/connect", true, { method: "POST", body }).event,
    );
    expect(isActionFailure(outcome)).toBe(true);
  });

  test("a visitor's answer goes to sign-in and is never sent", async () => {
    const body = new URLSearchParams({ oauth_query: QUERY, answer: "allow" });
    const outcome = await run(
      actions.default as never,
      event("https://unset.test/connect", false, { method: "POST", body }).event,
    );
    expect(isRedirect(outcome)).toBe(true);
    expect(answers).toEqual([]);
  });
});
