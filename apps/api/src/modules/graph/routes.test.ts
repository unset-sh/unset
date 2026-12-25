// The graph routes: the caller's own side, a request to an account with no inbox, and the inbox with names.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import { internalApi } from "../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../app-tests/test-deps/index.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };
const allowed = { may: async () => "allow" as const };
const send = (method: string, path: string) =>
  new Request(`http://backend${path}`, {
    method,
    headers: { cookie: "s=1", origin: WEB_ORIGIN },
  });

describe("graph routes", () => {
  test("asking an account that has no inbox yet is inbox_missing", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          ask: async () => ({ ok: false, failure: "inbox_missing" }),
        } as never,
      }),
    );
    const response = await app.handle(send("PUT", `/users/${OTHER}/follow`));
    expect(response.status).toBe(409);
  });

  test("a change whose turn did not come in time is busy, and worth another try", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: { ask: async () => ({ ok: false, failure: "busy" }) } as never,
      }),
    );
    const response = await app.handle(send("PUT", `/users/${OTHER}/follow`));
    expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([503, "busy"]);
  });

  test("a new member past today's allowance is new_member_limit and nothing is asked; a failed ask gives back what it was charged", async () => {
    const asked: string[] = [];
    const refunded: string[] = [];
    let spentFor: Date | undefined;
    const app = (answer: "charged" | "ok" | "limited" | "unavailable", ask: "ok" | "failed") =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          trust: {
            ...testDeps().trust,
            allow: async (_did, action, at) => (asked.push(action), (spentFor = at), answer),
            refund: async (_did, action, at) => void refunded.push(at === spentFor ? action : "another moment"),
          },
          graph: {
            ask: async () =>
              ask === "ok" ? { ok: true, value: { state: "pending" } } : { ok: false, failure: "pds_unreachable" },
          } as never,
        }),
      );
    const limited = await app("limited", "ok").handle(send("PUT", `/users/${OTHER}/friend`));
    expect([limited.status, ((await limited.json()) as { code: string }).code]).toEqual([429, "new_member_limit"]);
    const unknown = await app("unavailable", "ok").handle(send("PUT", `/users/${OTHER}/follow`));
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([503, "trust_unavailable"]);
    expect((await app("charged", "ok").handle(send("PUT", `/users/${OTHER}/follow`))).status).toBe(200);
    // Not limited, so not charged: giving one back would undo an earlier action's.
    expect((await app("ok", "failed").handle(send("PUT", `/users/${OTHER}/friend`))).status).toBe(503);
    expect(refunded).toEqual([]);
    expect((await app("charged", "failed").handle(send("PUT", `/users/${OTHER}/friend`))).status).toBe(503);
    expect(asked).toEqual(["friend", "follow", "follow", "friend", "friend"]);
    expect(refunded).toEqual(["friend"]);
  });

  test("a request is answered with its name, and a follow has none", async () => {
    const graph = {
      ask: async (_me: Did, _other: Did, kind: string) => ({
        ok: true,
        value: kind === "friend" ? { state: "pending", friendship: "mine:3lzy2ji4nxx2k" } : { state: "accepted" },
      }),
    } as never;
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, graph }));
    const put = async (kind: string) => (await app.handle(send("PUT", `/users/${OTHER}/${kind}`))).json();
    expect(await put("friend")).toEqual({ state: "pending", friendship: "mine:3lzy2ji4nxx2k" });
    expect(await put("follow")).toEqual({ state: "accepted" });
  });

  test("the friendship a page names reaches the ending, and another one by now is a 409", async () => {
    const ended: unknown[] = [];
    const graph = {
      end: async (...args: unknown[]) => (ended.push(args), { ok: false, failure: "friendship_changed" }),
    } as never;
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, graph }));
    const late = await app.handle(send("DELETE", `/users/${OTHER}/friend?friendship=3lzy2ji4nxx2k`));
    expect([late.status, ((await late.json()) as { code: string }).code]).toEqual([409, "friendship_changed"]);
    // One that names none does not say what it means. An unfollow needs no name.
    const none = await app.handle(send("DELETE", `/users/${OTHER}/friend`));
    expect([none.status, ((await none.json()) as { code: string }).code]).toEqual([409, "friendship_changed"]);
    expect(ended).toHaveLength(1);
    await app.handle(send("DELETE", `/users/${OTHER}/follow`));
    expect(ended).toEqual([
      [ME, OTHER, "friend", "3lzy2ji4nxx2k"],
      [ME, OTHER, "follow", undefined],
    ]);
    expect((await app.handle(send("DELETE", `/users/${OTHER}/friend?friendship=`))).status).toBe(422);
    expect(ended).toHaveLength(2);
  });

  test("the inbox says nothing of an asker being a new member", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        trust: { ...testDeps().trust, newcomer: async (did) => asked.push(did) > 0 },
        graph: {
          inbox: async () => ({
            ok: true,
            value: {
              requests: [
                {
                  did: OTHER,
                  kind: "friend",
                  createdAt: "2026-12-02T00:00:00Z",
                  request: "id:3lzy2ji4nxx2k",
                },
                { did: ME, kind: "friend", createdAt: "2026-12-01T00:00:00Z", request: "id:3lzy2ji4nxx2m" },
              ],
              notices: [],
            },
          }),
        } as never,
        publicProfiles: {
          read: async () => ({ ok: false, reason: "not_found" }),
        },
      }),
    );
    const body = (await (await app.handle(new Request("http://backend/me/inbox"))).json()) as {
      requests: unknown[];
    };
    expect(body.requests).toEqual([
      { did: OTHER, kind: "friend", createdAt: "2026-12-02T00:00:00Z", request: "id:3lzy2ji4nxx2k" },
      { did: ME, kind: "friend", createdAt: "2026-12-01T00:00:00Z", request: "id:3lzy2ji4nxx2m" },
    ]);
    expect(asked).toEqual([]);
  });

  test("only a friend request is answered: a follow needs no answer, so one is refused with nothing done", async () => {
    const answered: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          answer: async (...args: unknown[]) => {
            answered.push(args);
            return { ok: true, value: undefined };
          },
        } as never,
      }),
    );
    const answer = (kind: string, to = app, named: object = { request: "id:3lzy2ji4nxx2k" }) =>
      to.handle(
        new Request("http://backend/me/inbox/answers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ did: OTHER, kind, ...named, answer: "approved" }),
        }),
      );
    const refused = await answer("follow");
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([422, "invalid_request"]);
    // One that does not say which request it is to is an answer to none.
    for (const named of [{}, { request: "" }, { request: null }, { request: "x".repeat(133) }])
      expect((await answer("friend", app, named)).status).toBe(422);
    expect(answered).toEqual([]);
    expect((await answer("friend")).status).toBe(200);
    expect(answered).toEqual([[ME, OTHER, true, "id:3lzy2ji4nxx2k"]]);
    const another = { answer: async () => ({ ok: false, failure: "friendship_changed" }) } as never;
    const stale = await answer(
      "friend",
      internalApi(testDeps({ sessions: signedIn, authorizer: allowed, graph: another })),
    );
    expect([stale.status, ((await stale.json()) as { code: string }).code]).toEqual([409, "friendship_changed"]);
    const friends = { answer: async () => ({ ok: false, failure: "already_friends" }) } as never;
    const late = await answer(
      "friend",
      internalApi(testDeps({ sessions: signedIn, authorizer: allowed, graph: friends })),
    );
    expect([late.status, ((await late.json()) as { code: string }).code]).toEqual([409, "already_friends"]);
  });

  test("the inbox answers one part, and the next for the cursor it gave", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          inbox: async (_me: string, cursor?: string) => ({
            ok: true,
            value: {
              requests: [],
              notices: [],
              ...(cursor === undefined ? { cursor: "3kaaa" } : { incomplete: true }),
            },
          }),
        } as never,
      }),
    );
    const part = async (query: string) => app.handle(new Request(`http://backend/me/inbox${query}`));
    expect(await (await part("")).json()).toEqual({ requests: [], notices: [], cursor: "3kaaa" });
    expect(await (await part("?cursor=3kaaa")).json()).toEqual({ requests: [], notices: [], incomplete: true });
    expect((await part(`?cursor=${"x".repeat(513)}`)).status).toBe(422);
  });

  test("an asker whose own server never answers is listed without a name, not waited for", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          inbox: async () => ({
            ok: true,
            value: {
              requests: [
                { did: OTHER, kind: "friend", createdAt: "2026-12-02T00:00:00Z", request: "id:3lzy2ji4nxx2k" },
              ],
              notices: [],
            },
          }),
        } as never,
        publicProfiles: { read: () => new Promise(() => undefined) },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/inbox"));
    expect(await response.json()).toEqual({
      requests: [{ did: OTHER, kind: "friend", createdAt: "2026-12-02T00:00:00Z", request: "id:3lzy2ji4nxx2k" }],
      notices: [],
    });
  }, 8_000);

  test("the inbox names each asker from their public profile", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          inbox: async () => ({
            ok: true,
            value: {
              requests: [
                {
                  did: OTHER,
                  kind: "friend",
                  createdAt: "2026-12-02T00:00:00Z",
                  request: "id:3lzy2ji4nxx2k",
                },
              ],
              notices: [],
            },
          }),
        } as never,
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: OTHER, handle: "b.test", displayName: "Bea" },
            cards: [],
            visibility: "public",
            style: DEFAULT_STYLE,
          }),
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/inbox"));
    expect(await response.json()).toEqual({
      requests: [
        {
          did: OTHER,
          handle: "b.test",
          displayName: "Bea",
          kind: "friend",
          createdAt: "2026-12-02T00:00:00Z",
          request: "id:3lzy2ji4nxx2k",
        },
      ],
      notices: [],
    });
  });

  test("a report goes out as the caller; to themself, or with no moderation service, it does not", async () => {
    const sent: unknown[] = [];
    const app = (report?: (...args: unknown[]) => Promise<unknown>) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          report: report as never,
        }),
      );
    const post = (subject: string) =>
      new Request("http://backend/reports", {
        method: "POST",
        headers: {
          cookie: "s=1",
          origin: WEB_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ subject, reason: "harassment", details: "  " }),
      });
    const reporting = app(async (...args) => {
      sent.push(args);
      return { ok: true };
    });
    expect((await reporting.handle(post(OTHER))).status).toBe(201);
    expect(sent).toEqual([[ME, { kind: "account", did: OTHER }, "harassment", undefined]]);
    expect((await reporting.handle(post(ME))).status).toBe(400);
    const off = await app(undefined).handle(post(OTHER));
    expect([off.status, ((await off.json()) as { code: string }).code]).toEqual([503, "reports_unavailable"]);
    const old = await app(async () => ({
      ok: false,
      failure: "scope_missing",
    })).handle(post(OTHER));
    expect(old.status).toBe(403);
  });

  test("block and mute reach their own routes, not the follow and friend one", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          block: async (_me: Did, other: Did) => (
            asked.push(`block ${other}`),
            { ok: true, value: { waiting: false } }
          ),
          unblock: async (_me: Did, other: Did) => (asked.push(`unblock ${other}`), { ok: true, value: undefined }),
          mute: async (_me: Did, other: Did, on: boolean) => (
            asked.push(`mute ${on} ${other}`),
            { ok: true, value: undefined }
          ),
        } as never,
      }),
    );
    for (const [method, path, on] of [
      ["PUT", "block", true],
      ["DELETE", "block", false],
      ["PUT", "mute", true],
      ["DELETE", "mute", false],
    ] as const) {
      const response = await app.handle(send(method, `/users/${OTHER}/${path}`));
      expect(await response.json()).toEqual({ on });
    }
    expect(asked).toEqual([`block ${OTHER}`, `unblock ${OTHER}`, `mute true ${OTHER}`, `mute false ${OTHER}`]);
  });

  test("People I choose lists, adds and drops for the caller, and refuses a blocked account or a full list", async () => {
    const calls: unknown[] = [];
    const answer: {
      current: { ok: true; value: { waiting: boolean } } | { ok: false; failure: string };
    } = {
      current: { ok: true, value: { waiting: false } },
    };
    const graph = {
      chosen: async () => ({ ok: true, value: [OTHER] }),
      choose: async (...args: unknown[]) => (calls.push(args), answer.current),
    } as never;
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, graph }));
    expect(await (await app.handle(new Request("http://backend/me/chosen"))).json()).toEqual({ members: [OTHER] });
    expect((await app.handle(send("PUT", `/me/chosen/${OTHER}`))).status).toBe(200);
    expect((await app.handle(send("DELETE", `/me/chosen/${OTHER}`))).status).toBe(200);
    expect(calls).toEqual([
      [ME, OTHER, true],
      [ME, OTHER, false],
    ]);
    const refused = async (failure: string) => {
      answer.current = { ok: false, failure };
      const response = await app.handle(send("PUT", `/me/chosen/${OTHER}`));
      return [response.status, ((await response.json()) as { code: string }).code];
    };
    expect(await refused("blocked")).toEqual([403, "blocked"]);
    expect(await refused("chosen_full")).toEqual([409, "chosen_full"]);
    expect(await refused("self")).toEqual([400, "self"]);
  });

  test("People I choose refuses a caller with no session, or one the authorizer denies or cannot answer", async () => {
    const choose = () => {
      throw new Error("not reached");
    };
    const graph = { chosen: choose, choose } as never;
    const signedOut = internalApi(
      testDeps({
        sessions: { current: async () => null },
        authorizer: allowed,
        graph,
      }),
    );
    expect((await signedOut.handle(send("PUT", `/me/chosen/${OTHER}`))).status).toBe(401);
    expect((await signedOut.handle(new Request("http://backend/me/chosen"))).status).toBe(401);
    const denied = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "deny" as const },
        graph,
      }),
    );
    expect((await denied.handle(send("PUT", `/me/chosen/${OTHER}`))).status).toBe(403);
    const down = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "unavailable" as const },
        graph,
      }),
    );
    expect((await down.handle(send("DELETE", `/me/chosen/${OTHER}`))).status).toBe(503);
  });

  test("an address answers whose account it is, with a profile or without", async () => {
    const at = async (found: unknown) => {
      const publicProfiles = { identity: async () => found } as never;
      const response = await internalApi(testDeps({ sessions: signedIn, authorizer: allowed, publicProfiles })).handle(
        new Request("http://backend/users/b.test/identity"),
      );
      return [response.status, await response.json()];
    };
    expect(await at({ ok: true, did: OTHER, handle: "b.test" })).toEqual([200, { did: OTHER, handle: "b.test" }]);
    expect((await at({ ok: false, reason: "not_found" }))[0]).toBe(404);
    expect((await at({ ok: false, reason: "unavailable" }))[0]).toBe(503);
  });

  test("the accounts the caller blocked and muted come back named", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        graph: {
          hidden: async () => ({
            ok: true,
            value: { blocked: new Set([OTHER]), muted: new Set<string>() },
          }),
        } as never,
        publicProfiles: {
          read: async () => ({
            ok: false,
            reason: "no_profile",
            did: OTHER,
            handle: "b.test",
          }),
        } as never,
      }),
    );
    const response = await app.handle(new Request("http://backend/me/hidden"));
    expect(await response.json()).toEqual({
      blocked: [{ did: OTHER, handle: "b.test" }],
      muted: [],
    });
  });
});
