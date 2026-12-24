// Restore, classify, retry. The OAuth client and the session end are fakes; the XRPC client is
// the real @atproto/api Agent over a fake fetchHandler, except where the test throws before any XRPC.

import { spaceAnswer } from "../test-space-rules.ts";
import { describe, expect, test } from "bun:test";
import { AuthMethodUnsatisfiableError, TokenInvalidError, TokenRefreshError } from "@atproto/oauth-client";
import { changeTime, eachInChangeTime, inChangeTime } from "../../../shared/change-time.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { LogEvent, Logger } from "../../../shared/log/index.ts";
import { StoreError } from "../../../shared/store-error.ts";
import { createPdsCall, type PdsContext } from "./pds-call.ts";
import { applyRecordWrites } from "./repo-record.ts";
import { ensureSpace, putRecord } from "./space-client.ts";
import { createMemberLists } from "./space-repo.ts";
import { sessionOver } from "./test-session.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const HEAD = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a";

function harness(
  world: {
    restore?: () => Promise<{ fetchHandler(url: string, init?: RequestInit): Promise<Response> }>;
    token?: boolean;
    sameAccount?: () => Promise<boolean>;
    fetch?: (url: string) => Promise<Response>;
  } = {},
) {
  const ended: Did[] = [];
  const lines: LogEvent[] = [];
  const log: Logger = {
    info: (event) => lines.push(event),
    warn: (event) => lines.push(event),
    error: (event) => lines.push(event),
    logError: () => undefined,
  };
  let fetches = 0;
  const api = createPdsCall({
    client: {
      restore: async () =>
        world.restore === undefined
          ? {
              async fetchHandler(url: string) {
                fetches += 1;
                return world.fetch === undefined ? Response.json({ ok: true }) : world.fetch(url);
              },
            }
          : world.restore(),
    },
    attempt: (use) => use(),
    forgetGrant: async (did) => {
      ended.push(did);
    },
    tokenSetRemains: async () => world.token !== false && ended.length === 0,
    ...(world.sameAccount === undefined ? {} : { sameAccount: world.sameAccount }),
    log,
  });
  const ctx = (deadlineAt: number, deadline: AbortSignal = new AbortController().signal): PdsContext => ({
    memo: new Map(),
    deadline,
    deadlineAt,
  });
  return { ...api, ended, lines, fetches: () => fetches, ctx };
}

const IDEMPOTENT = { idempotent: true };
// `deadlineAt` is on performance.now()'s clock, like the route handler's (shared/http routes.ts).
const far = () => performance.now() + 60_000;
const httpError = (status: number, name = "XRPCError") => Object.assign(new Error(name), { status, name });

describe("pdsCall", () => {
  test("pdsCall.retry_respects_deadline", async () => {
    let calls = 0;
    const { pdsCall, ctx } = harness();
    const result = await pdsCall(
      ctx(performance.now() + 50),
      DID,
      async () => {
        calls += 1;
        throw httpError(503);
      },
      { idempotent: true, timeoutMs: 10_000 },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(calls).toBe(1);
  });

  test("a change ends with its time: its calls are neither waited for nor tried again after it", async () => {
    let calls = 0;
    const { pdsCall } = harness();
    const never = async () => {
      calls += 1;
      return new Promise<never>(() => undefined);
    };
    const start = performance.now();
    const results = await inChangeTime(
      async () => [await pdsCall(null, DID, never, IDEMPOTENT), await pdsCall(null, DID, never, IDEMPOTENT)],
      100,
    );
    expect(results).toMatchObject([{ kind: "transient" }, { kind: "transient" }]);
    expect(calls).toBe(1);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test("a change does not wait past its time for a grant to be renewed", async () => {
    const { pdsCall } = harness({ restore: () => new Promise(() => undefined) });
    const start = performance.now();
    const result = await inChangeTime(() => pdsCall(null, DID, async () => "sent", IDEMPOTENT), 100);
    expect(result).toMatchObject({ kind: "transient" });
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test("a change made of several turns has one time for all of them", async () => {
    const group = eachInChangeTime({ whole: async () => inChangeTime(async () => changeTime()?.deadlineAt, 1) });
    const start = performance.now();
    expect(await group.whole()).toBeGreaterThan(start + 1_000);
  });

  test("pdsCall.retries_inside_the_request_deadline", async () => {
    // A 30 s request (REQUEST_DEADLINE_MS's default) leaves room for the wait and one more 10 s call.
    let calls = 0;
    const { pdsCall, ctx } = harness();
    const result = await pdsCall(
      ctx(performance.now() + 30_000),
      DID,
      async () => {
        calls += 1;
        if (calls === 1) throw httpError(503);
        return "ok";
      },
      { idempotent: true },
    );
    expect(result).toEqual({ kind: "ok", value: "ok" });
    expect(calls).toBe(2);
  });

  test("pdsCall.nonce_challenge_is_the_librarys_to_answer", async () => {
    // The OAuth library answered it once already (member-session.test.ts): run no more, and nobody is signed out.
    let calls = 0;
    const { pdsCall, ended, ctx } = harness();
    const challenged = await pdsCall(
      ctx(far()),
      DID,
      async () => {
        calls += 1;
        throw Object.assign(new Error("nonce"), { status: 401, error: "use_dpop_nonce" });
      },
      { idempotent: true },
    );
    expect(challenged).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(calls).toBe(1);
    expect(ended).toEqual([]);
  });

  test("pdsCall.5xx_idempotent_retry", async () => {
    let calls = 0;
    const { pdsCall, ctx } = harness();
    const retried = await pdsCall(
      ctx(far()),
      DID,
      async () => {
        calls += 1;
        if (calls === 1) throw httpError(503);
        return "ok";
      },
      { idempotent: true, timeoutMs: 1000 },
    );
    expect(retried).toEqual({ kind: "ok", value: "ok" });
    expect(calls).toBe(2);
    calls = 0;
    const once = await pdsCall(
      ctx(far()),
      DID,
      async () => {
        calls += 1;
        throw httpError(503);
      },
      { idempotent: false },
    );
    expect(once).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(calls).toBe(1);
  });

  test("pdsCall.a_write_that_may_have_landed_is_no_unexpected_error", async () => {
    const { pdsCall, lines, fetches } = harness({ fetch: async () => new Response(null, { status: 503 }) });
    const gone = [{ op: "delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" }] as const;
    expect(await applyRecordWrites(pdsCall, null, DID, gone, HEAD)).toEqual({
      kind: "transient",
      code: "pds_unavailable",
    });
    expect(fetches()).toBe(1);
    expect(lines).toEqual([]);
  });

  test("pdsCall.a_refusal_after_an_attempt_that_may_have_landed_settles_nothing", async () => {
    const refused = () => Response.json({ error: "AccountDeactivated" }, { status: 401 });
    const answers = [new Response(null, { status: 503 }), refused(), refused()];
    const { pdsCall, fetches } = harness({ fetch: async () => answers.shift() as Response });
    const upload = () => pdsCall(null, DID, (_xrpc, client) => client.uploadBlob(new Uint8Array([1])), IDEMPOTENT);
    expect(await upload()).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(fetches()).toBe(2);
    expect(await upload()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "refused" });
  });

  test("pdsCall.401_auth_dead", async () => {
    const { pdsCall, ended, ctx } = harness({ token: false });
    const result = await pdsCall(
      ctx(far()),
      DID,
      async () => {
        throw httpError(401, "InvalidToken");
      },
      { idempotent: true },
    );
    expect(result).toEqual({ kind: "auth_dead" });
    // The set is gone already: nothing is left to forget.
    expect(ended).toEqual([]);
  });

  test("pdsCall.401_refresh_throws_is_transient", async () => {
    const { pdsCall, ended, lines, ctx } = harness({ token: true });
    const result = await pdsCall(
      ctx(far()),
      DID,
      async () => {
        throw httpError(401, "InvalidToken");
      },
      { idempotent: true },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(ended).toEqual([]);
    expect(lines).toContain("pds.401_with_live_set");
  });

  test("pdsCall.issuer_mismatch_auth_dead", async () => {
    const { pdsCall, ended } = harness({
      restore: async () => {
        throw new TokenInvalidError(DID, "invalid", { cause: new TypeError("Issuer mismatch") });
      },
    });
    expect(await pdsCall(null, DID, async () => "no", { idempotent: true })).toEqual({ kind: "auth_dead" });
    expect(ended).toEqual([DID]);
  });

  test("pdsCall.auth_method_unsatisfiable_auth_dead", async () => {
    const { pdsCall, ended } = harness({
      restore: async () => {
        throw new AuthMethodUnsatisfiableError("key gone");
      },
    });
    expect(await pdsCall(null, DID, async () => "no", { idempotent: true })).toEqual({ kind: "auth_dead" });
    expect(ended).toEqual([DID]);
  });

  test("pdsCall.refresh_revoked", async () => {
    const { pdsCall, ended } = harness({
      restore: async () => {
        throw new TokenRefreshError(DID, "The session was revoked");
      },
    });
    expect(await pdsCall(null, DID, async () => "no", { idempotent: true })).toEqual({ kind: "auth_dead" });
    expect(ended).toEqual([DID]);
  });

  test("pdsCall.lock_timeout", async () => {
    const { pdsCall, ended } = harness({
      restore: async () => {
        const error = new Error("lock");
        error.name = "LeaseError";
        Object.assign(error, { code: "lease.busy" });
        throw error;
      },
    });
    expect(await pdsCall(null, DID, async () => "no", { idempotent: true })).toEqual({
      kind: "transient",
      code: "lock_timeout",
      wroteNothing: "not_sent",
    });
    expect(ended).toEqual([]);
  });

  test("pdsCall.429", async () => {
    let calls = 0;
    const { pdsCall } = harness();
    const result = await pdsCall(
      null,
      DID,
      async () => {
        calls += 1;
        throw httpError(429);
      },
      { idempotent: true },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_rate_limited" });
    expect(calls).toBe(1);
  });

  test("pdsCall.scope_missing", async () => {
    const { pdsCall } = harness();
    const missing = await pdsCall(
      null,
      DID,
      async () => {
        throw Object.assign(new Error("Missing required scope"), {
          name: "ScopeMissingError",
          status: 403,
        });
      },
      { idempotent: true },
    );
    expect(missing).toEqual({ kind: "scope_missing" });
    const wrong = await pdsCall(
      null,
      DID,
      async () => {
        throw Object.assign(new Error("nope"), { name: "ScopeMissing", status: 403 });
      },
      { idempotent: true },
    );
    expect(wrong).toEqual({ kind: "rejected", xrpcError: "ScopeMissing", status: 403 });
  });

  test("pdsCall.scope_missing_from_the_pds_answer", async () => {
    // What a PDS sends for a write its grant does not cover: ScopeMissingError (status 403, name "ScopeMissingError"),
    // written as {error: name, message}. The real Agent then throws an XRPCError: `error` is that name, while `name`
    // stays "Error". This once read as an outage.
    const scope = "repo:sh.unset.card?action=create";
    const { pdsCall, lines } = harness({
      fetch: async () =>
        Response.json({ error: "ScopeMissingError", message: `Missing required scope "${scope}"` }, { status: 403 }),
    });
    const result = await pdsCall(
      null,
      DID,
      (agent) =>
        agent.com.atproto.repo.createRecord({
          repo: DID,
          collection: "sh.unset.card",
          record: { $type: "sh.unset.card" },
        }),
      { idempotent: false },
    );
    expect(result).toEqual({ kind: "scope_missing" });
    expect(lines).toEqual(["pds.scope_missing"]);
  });

  test("pdsCall.insufficient_scope_challenge", async () => {
    // RFC 6750 section 3.1: a 403 whose WWW-Authenticate names error="insufficient_scope" is the same refusal.
    const { pdsCall } = harness({
      fetch: async () =>
        new Response(JSON.stringify({ error: "Forbidden", message: "nope" }), {
          status: 403,
          headers: { "content-type": "application/json", "www-authenticate": 'DPoP error="insufficient_scope"' },
        }),
    });
    const result = await pdsCall(
      null,
      DID,
      (agent) => agent.com.atproto.repo.deleteRecord({ repo: DID, collection: "sh.unset.card", rkey: "3l2" }),
      { idempotent: false },
    );
    expect(result).toEqual({ kind: "scope_missing" });
  });

  test("pdsCall.timeout", async () => {
    const { pdsCall } = harness();
    const started = Date.now();
    const result = await pdsCall(null, DID, () => new Promise(() => undefined), { idempotent: false, timeoutMs: 40 });
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(Date.now() - started).toBeLessThan(250);
  });

  test("pdsCall.request_deadline", async () => {
    let calls = 0;
    const { pdsCall, ctx } = harness();
    const deadline = AbortSignal.timeout(200);
    const started = Date.now();
    const result = await pdsCall(
      ctx(started + 200, deadline),
      DID,
      () => {
        calls += 1;
        return new Promise(() => undefined);
      },
      { idempotent: true, timeoutMs: 10_000 },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(Date.now() - started).toBeLessThan(250);
    expect(calls).toBe(1);
  });

  test("pdsCall.spent_deadline_never_dispatches", async () => {
    // A request past its deadline has already answered 503: no write may start after that.
    let calls = 0;
    const { pdsCall, ctx } = harness();
    const result = await pdsCall(
      ctx(far(), AbortSignal.abort()),
      DID,
      async () => {
        calls += 1;
      },
      { idempotent: false },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
    expect(calls).toBe(0);
  });

  test.each(["the signal", "the clock, before a busy process hears the signal"])(
    "restores no session once the look at whose account it is outlasts the time, by %s",
    async (by) => {
      let restores = 0;
      const timer = new AbortController();
      const { pdsCall, ctx } = harness({
        restore: async () => {
          restores += 1;
          return { fetchHandler: async () => Response.json({}) };
        },
        sameAccount: async () => {
          if (by === "the signal") timer.abort();
          else await Bun.sleep(30);
          return true;
        },
      });
      const until = by === "the signal" ? far() : performance.now() + 20;
      const result = await pdsCall(ctx(until, timer.signal), DID, async () => "sent", IDEMPOTENT);
      expect(result).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
      expect(restores).toBe(0);
    },
  );

  test.each([
    ["the look at whose account it is", 1],
    ["restoring that session", 2],
  ])("goes on with no newer sign-in's session once %s outlasts the time", async (_what, restoresAtMost) => {
    const timer = new AbortController();
    let [restores, looks, sent] = [0, 0, 0];
    const { pdsCall, ctx } = harness({
      restore: async () => {
        restores += 1;
        if (restores === 1) return { fetchHandler: () => Promise.reject(new StoreError("store.superseded")) };
        timer.abort();
        return {
          fetchHandler: async () => {
            sent += 1;
            return Response.json({});
          },
        };
      },
      sameAccount: async () => {
        looks += 1;
        if (looks === 2 && restoresAtMost === 1) timer.abort();
        return true;
      },
    });
    const result = await pdsCall(
      ctx(far(), timer.signal),
      DID,
      (xrpc) => xrpc.com.atproto.server.getSession(),
      IDEMPOTENT,
    );
    // What the call goes on with after its answer would show by now.
    await Bun.sleep(10);
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect([restores, sent]).toEqual([restoresAtMost, 0]);
  });

  test("pdsCall.deadline_during_restore_never_dispatches", async () => {
    // The deadline fires while the session is restored (a token refresh, a contended lock). The write must not start,
    // and nothing it could reject with may go unobserved: web treats an unhandled rejection as fatal (server.ts).
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let calls = 0;
      const timer = new AbortController();
      const { pdsCall, ctx } = harness({
        restore: async () => {
          timer.abort();
          return { fetchHandler: async () => Response.json({}) };
        },
      });
      const result = await pdsCall(
        ctx(far(), timer.signal),
        DID,
        () => {
          calls += 1;
          return new Promise((_, reject) => setTimeout(() => reject(httpError(500)), 5));
        },
        { idempotent: false },
      );
      await new Promise((done) => setTimeout(done, 30));
      expect(result).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
      expect(calls).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("pdsCall.never_throws", async () => {
    const { pdsCall, lines } = harness();
    const result = await pdsCall(
      null,
      DID,
      () => {
        throw new TypeError("nope");
      },
      { idempotent: true },
    );
    expect(result).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(lines).toContain("pds.unexpected");
  });
});

describe("a call in a space", () => {
  const space = `at:space/${DID}/sh.unset.space.private/self`;
  const at = { collection: "community.lexicon.bookmarks.bookmark", rkey: "a" };

  test("sends no write once the call is stopped, though the look before it was answered", async () => {
    const stop = new AbortController();
    const sent: string[] = [];
    const { pdsCall } = harness({
      fetch: async (url) => {
        const method = new URL(url, "https://pds.test").pathname.split(".").at(-1) ?? "";
        sent.push(method);
        if (method === "listSpaces") stop.abort();
        return Response.json({ spaces: [{ space }] });
      },
    });
    const write = await pdsCall(
      null,
      DID,
      async (_agent, client) => putRecord(client, await ensureSpace(client, DID), at, {}),
      { idempotent: true, stop: stop.signal },
    );
    expect(write.kind).toBe("transient");
    await Bun.sleep(20);
    expect(sent).toEqual(["listSpaces"]);
  });

  test("is sent twice at most to a server that fails, and once when it may not be repeated", async () => {
    for (const [idempotent, times] of [
      [true, 2],
      [false, 1],
    ] as const) {
      const { pdsCall, fetches } = harness({
        fetch: async () => Response.json({ error: "InternalServerError", message: "down" }, { status: 503 }),
      });
      const write = await pdsCall(null, DID, (_agent, client) => putRecord(client, space, at, {}), { idempotent });
      expect(write).toEqual({ kind: "transient", code: "pds_unavailable" });
      expect(fetches()).toBe(times);
    }
  });

  test("that changes a member list is sent twice at most, to a server that fails", async () => {
    const friends = "sh.unset.space.friends";
    const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const sent: string[] = [];
    const { pdsCall } = harness({
      fetch: async (url) => {
        const method = new URL(url, "https://pds.test").pathname.split(".").at(-1) ?? "";
        sent.push(method);
        if (method === "getSpace") return spaceAnswer(`at:space/${DID}/${friends}/self`);
        return method === "listSpaces"
          ? Response.json({ spaces: [{ space: `at:space/${DID}/${friends}/self` }] })
          : Response.json({ error: "InternalServerError", message: "down" }, { status: 503 });
      },
    });
    const lists = createMemberLists(pdsCall, { warn: () => undefined });
    expect(await lists.add(DID, friends, [BOB])).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(sent.filter((method) => method === "putMembers")).toHaveLength(2);
    expect((await lists.remove(DID, friends, [BOB])).ok).toBe(false);
    expect(sent.filter((method) => method === "removeMembers")).toHaveLength(2);
  });
});

describe("a call asked for by an account that was deleted, for a member who signed up again", () => {
  const writes: string[] = [];
  const restore = async () =>
    sessionOver(async (at) => {
      writes.push(at.pathname);
      return Response.json({ uri: `at://${DID}/x.y.z/a`, cid: HEAD });
    });
  const put = (agent: { com: { atproto: { repo: { putRecord: (input: never) => Promise<unknown> } } } }) =>
    agent.com.atproto.repo.putRecord({ repo: DID, collection: "x.y.z", rkey: "a", record: {} } as never);

  test("sends nothing, reads included, and leaves the new account's sign-in", async () => {
    writes.length = 0;
    const { pdsCall, ended, ctx } = harness({ restore, sameAccount: async () => false });
    for (const idempotent of [true, false])
      expect(await pdsCall(ctx(far()), DID, put, { idempotent })).toEqual({ kind: "auth_dead" });
    expect(writes).toEqual([]);
    expect(ended).toEqual([]);
  });

  test("makes no further write once that has happened, on a client the request already had", async () => {
    writes.length = 0;
    let same = true;
    const { pdsCall, ctx } = harness({ restore, sameAccount: async () => same });
    const request = ctx(far());
    expect((await pdsCall(request, DID, put, IDEMPOTENT)).kind).toBe("ok");
    same = false;
    expect(await pdsCall(request, DID, put, IDEMPOTENT)).toEqual({ kind: "auth_dead" });
    same = true;
    const between = await pdsCall(
      request,
      DID,
      async (agent) => {
        await put(agent);
        same = false;
        await put(agent);
      },
      IDEMPOTENT,
    );
    expect(between).toEqual({ kind: "auth_dead" });
    expect(writes).toHaveLength(2);
  });

  test("sends nothing while nobody can say whose it is", async () => {
    writes.length = 0;
    const { pdsCall, ctx } = harness({ restore, sameAccount: () => Promise.reject(new Error("no database")) });
    expect(await pdsCall(ctx(far()), DID, put, IDEMPOTENT)).toMatchObject({ code: "pds_unavailable" });
    expect(writes).toEqual([]);
  });
});
