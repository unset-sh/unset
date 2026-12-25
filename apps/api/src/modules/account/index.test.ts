import { confirmedClaim } from "./test-claim.ts";
import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import type { PasskeysPort } from "../security/passkey/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";
import { withinTime } from "../../shared/change-time.ts";
import type { ExportPort } from "./contracts.ts";
import { type MemberExport, spacesOf } from "./export.ts";
import { HELD } from "./held.ts";

describe("downloading the caller's data", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const app = (
    passkeys: Partial<Pick<PasskeysPort, "takeStepUp">>,
    gathered: { count: number },
    list: SessionsPort["list"] = async () => ({ ok: true, sessions: [] }),
  ) =>
    internalApi(
      testDeps({
        sessions: { current: async () => ({ did: ME, expiresAt: new Date() }), list },
        authorizer: { may: async () => "allow" },
        passkeys: { takeStepUp: async () => null, ...passkeys },
        exportOf: async () => {
          gathered.count += 1;
          return "no_session";
        },
      }),
    );
  const download = (api: ReturnType<typeof app>, method = "POST") =>
    api.handle(new Request("http://backend/me/export", { method }));

  test("reading its address uses up no confirmation and gathers nothing", async () => {
    for (const method of ["GET", "HEAD"]) {
      const gathered = { count: 0 };
      let taken = 0;
      const response = await download(app({ takeStepUp: async () => (taken++, null) }, gathered), method);
      expect([method, response.ok, taken, gathered.count]).toEqual([method, false, 0, 0]);
    }
  });

  test("a sign-in that is over or too long ago is told so with its confirmation still there", async () => {
    for (const [reason, status] of [
      ["sign_in_again", 403],
      ["no_session", 401],
    ] as const) {
      const gathered = { count: 0 };
      let taken = 0;
      const response = await download(
        app({ takeStepUp: async () => (taken++, null) }, gathered, async () => ({ ok: false, reason })),
      );
      expect([response.status, taken, gathered.count]).toEqual([status, 0, 0]);
      expect(((await problemOf(response)) as { code: string }).code).toBe(reason);
    }
  });

  test("a confirmation comes first, and a refusal gathers nothing", async () => {
    for (const [gate, status, code] of [
      ["passkey_required", 403, "passkey_required"],
      ["sign_in_again", 403, "sign_in_again"],
      ["no_session", 401, "no_session"],
    ] as const) {
      const gathered = { count: 0 };
      const response = await download(app({ takeStepUp: async () => gate }, gathered));
      expect([response.status, gathered.count]).toEqual([status, 0]);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("the confirmation is used up before anything is gathered, and one already used is refused", async () => {
    const gathered = { count: 0 };
    let taken = 0;
    const api = app({ takeStepUp: async () => (++taken === 1 ? null : "passkey_required") }, gathered);
    expect((await download(api)).status).toBe(401);
    const again = await download(api);
    expect([again.status, gathered.count, taken]).toEqual([403, 1, 2]);
    expect(((await problemOf(again)) as { code: string }).code).toBe("passkey_required");
  });

  test("a confirmation store that does not answer fails closed and gathers nothing", async () => {
    const takeStepUp = () => Promise.reject(new Error("down"));
    const gathered = { count: 0 };
    const response = await download(app({ takeStepUp }, gathered));
    expect([response.status, gathered.count]).toEqual([500, 0]);
  });
});

describe("exports at once", () => {
  /** The API with a member per letter and one confirmation each, whose gathering ends when the test says so. */
  function waiting() {
    const gathering: { readonly end: () => void; readonly fail: () => void }[] = [];
    const confirmed = new Set(["a", "b", "c"]);
    let more = () => {};
    const memberOf = (headers: Headers) => headers.get("x-member") ?? "";
    const api = internalApi(
      testDeps({
        sessions: {
          current: async (headers) => ({
            did: `did:plc:${memberOf(headers).repeat(24)}` as Did,
            expiresAt: new Date(),
          }),
          list: async () => ({ ok: true, sessions: [] }),
        },
        authorizer: { may: async () => "allow" },
        passkeys: { takeStepUp: async (headers) => (confirmed.delete(memberOf(headers)) ? null : "passkey_required") },
        // Which answer it is does not matter here: `no_session` stands for the end of the gathering.
        exportOf: () =>
          new Promise((resolve, reject) => {
            gathering.push({ end: () => resolve("no_session"), fail: () => reject(new Error("down")) });
            more();
          }),
      }),
    );
    const send = async (member: string, signal?: AbortSignal) => {
      const init = { method: "POST", headers: { "x-member": member }, ...(signal === undefined ? {} : { signal }) };
      const response = await api.handle(new Request("http://backend/me/export", init));
      // A caller who left gets an empty answer.
      return [response.status, (JSON.parse((await response.text()) || "{}") as { code?: string }).code];
    };
    const running = async (count: number) => {
      while (gathering.length < count) await new Promise<void>((next) => (more = next));
    };
    return { send, gathering, running, confirmed };
  }
  const ENDED = [401, "no_session"];

  test("a member's second is told busy at once, and a confirmation they made since is still there", async () => {
    const { send, gathering, running, confirmed } = waiting();
    const first = send("a");
    await running(1);
    confirmed.add("a");
    expect(await send("a")).toEqual([503, "busy"]);
    expect([confirmed.has("a"), gathering.length]).toEqual([true, 1]);
    gathering[0]?.end();
    expect(await first).toEqual(ENDED);
  });

  test("another member is told busy at once too, with their confirmation there for when the place is free", async () => {
    const { send, gathering, running, confirmed } = waiting();
    const first = send("a");
    await running(1);
    const asked = performance.now();
    expect(await send("b")).toEqual([503, "busy"]);
    expect(performance.now() - asked).toBeLessThan(500);
    expect([confirmed.has("b"), gathering.length]).toEqual([true, 1]);
    gathering[0]?.end();
    expect(await first).toEqual(ENDED);
    const next = send("b");
    await running(2);
    gathering[1]?.end();
    expect(await next).toEqual(ENDED);
  });

  test("the place comes back after a refusal, a failure and a member who left", async () => {
    const { send, gathering, running, confirmed } = waiting();
    expect(await send("x")).toEqual([403, "passkey_required"]);
    const failing = send("a");
    await running(1);
    const leaving = new AbortController();
    const left = send("b", leaving.signal);
    leaving.abort();
    await left;
    expect([confirmed.has("b"), gathering.length]).toEqual([true, 1]);
    gathering[0]?.fail();
    expect(await failing).toEqual([500, "failed"]);
    for (const [at, member] of ["b", "c"].entries()) {
      const next = send(member);
      await running(at + 2);
      gathering[at + 1]?.end();
      expect(await next).toEqual(ENDED);
    }
  });
});

describe("an export's file", () => {
  /** What a member with one record in one space gets, `value` being the record. */
  const heldWith = (did: Did, value: unknown): MemberExport => ({
    account: {
      did,
      joinedAt: new Date(0),
      agreed: null,
      emailCheckedAt: null,
      securityEmail: null,
      authenticatorApp: false,
    },
    signIns: [],
    passkeys: [],
    agentConsents: [],
    notifications: [],
    notificationEvents: [],
    notificationSettings: [],
    searchAndAi: null,
    newMemberLimits: null,
    chat: null,
    communities: [],
    removals: [],
    plugins: [],
    spaces: [{ space: "s", available: true, records: [{ collection: "c", rkey: "r", value }] }],
    chatServer: null,
    coverage: { incomplete: [{ section: "spaces", space: "s", missing: "m" }], outside: ["o"] },
    sections: HELD,
  });
  const exporting = (exportOf: ExportPort) => {
    const api = internalApi(
      testDeps({
        sessions: {
          current: async (headers) => ({
            did: `did:plc:${(headers.get("x-member") ?? "").repeat(24)}` as Did,
            expiresAt: new Date(),
          }),
          list: async () => ({ ok: true, sessions: [] }),
        },
        authorizer: { may: async () => "allow" },
        passkeys: { takeStepUp: async () => null },
        exportOf,
      }),
    );
    return async (member: string, signal?: AbortSignal) =>
      api.handle(
        new Request("http://backend/me/export", {
          method: "POST",
          headers: { "x-member": member },
          signal: signal ?? null,
        }),
      );
  };

  describe("from a data server that stops answering", () => {
    /** Member a's server gives their page and then nothing, until the call to it is ended; everyone else's has nothing. */
    const slow = (ms?: number) => {
      const asked = Promise.withResolvers<void>();
      const download = exporting(async (did, _headers, _signedIn, leaving) => ({
        ...heldWith(did, null),
        spaces: await spacesOf(
          async (_did, type) => ({
            spaces: type === "sh.unset.space.private" && did.endsWith("a") ? [`at:space/${did}/${type}/self`] : [],
            whole: true,
          }),
          async (_viewer, _space, _repo, collection) => {
            if (collection === "sh.unset.actor.page") return { ok: true, records: [{ rkey: "self", value: 1 }] };
            const { promise, reject } = Promise.withResolvers<never>();
            withinTime(15_000).addEventListener("abort", () => reject(new Error("ended")));
            asked.resolve();
            return promise;
          },
          did,
          leaving,
          ms,
        ),
      }));
      return { download, asked: asked.promise };
    };

    test("the file comes in time with what was read, says what is missing, and the next member can begin", async () => {
      const { download } = slow(50);
      const answer = await download("a");
      expect(answer.status).toBe(200);
      expect(((await answer.json()) as MemberExport).spaces).toEqual([
        {
          space: "sh.unset.space.private/self",
          available: true,
          records: [{ collection: "sh.unset.actor.page", rkey: "self", value: 1 }],
        },
        { space: "sh.unset.space.private/self", available: false },
        { space: "sh.unset.space.followers", available: true, records: [] },
        { space: "sh.unset.space.friends", available: true, records: [] },
        { space: "sh.unset.space.chosen", available: true, records: [] },
      ]);
      expect((await download("b")).status).toBe(200);
    });

    test("a member who leaves gives the place back at once", async () => {
      const { download, asked } = slow();
      const leaving = new AbortController();
      const left = download("a", leaving.signal);
      await asked;
      expect((await download("b")).status).toBe(503);
      leaving.abort();
      await left;
      expect((await download("b")).status).toBe(200);
    });
  });

  test("the next export begins only once the one before it is a finished file", async () => {
    const seen: string[] = [];
    const download = exporting(async (did) => {
      const member = did.at(-1) ?? "";
      seen.push(`${member} gathered`);
      return heldWith(did, { toJSON: () => (seen.push(`${member} encoded`), "潮") });
    });
    const answers = await Promise.all([download("a"), download("b")]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(seen).toEqual(["a gathered", "a encoded", "b gathered", "b encoded"]);
  });

  test("is JSON text in UTF-8 with only what the answer's schema names, and none at all when a part is not as it says", async () => {
    const download = exporting(async (did) => {
      const { account, ...held } = heldWith(did, { t: "潮" });
      if (did.endsWith("b")) return { ...held, account: { ...account, token: "secret" } };
      return { ...held, account: did.endsWith("c") ? { ...account, authenticatorApp: "secret" as never } : account };
    });
    const good = await download("a");
    expect([good.status, good.headers.get("content-type")]).toEqual([200, "application/json;charset=utf-8"]);
    expect(((await good.json()) as MemberExport).spaces).toEqual([
      { space: "s", available: true, records: [{ collection: "c", rkey: "r", value: { t: "潮" } }] },
    ]);
    const more = await download("b");
    expect([more.status, (await more.text()).includes("secret")]).toEqual([200, false]);
    const wrong = await download("c");
    expect(wrong.status).toBe(500);
    expect(((await problemOf(wrong)) as { code: string }).code).toBe("failed");
    expect((await download("c")).status).toBe(500);
  });
});

describe("deleting the caller's account", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const remove = (app: ReturnType<typeof internalApi>, headers: Record<string, string> = {}, search = "") =>
    app.handle(
      new Request(`http://backend/me/account${search}`, {
        method: "DELETE",
        headers,
      }),
    );

  test("each outcome is its answer, and the session's headers reach Better Auth", async () => {
    for (const [outcome, status, code, body] of [
      ["ok", 204, undefined, undefined],
      ["ok_records_left", 200, undefined, { finished: true, recordsLeft: true }],
      ["unfinished", 202, undefined, { finished: false, recordsLeft: false }],
      ["unfinished_records_left", 202, undefined, { finished: false, recordsLeft: true }],
      ["no_session", 401, "no_session", undefined],
      ["records_failed", 503, "records_failed", undefined],
      ["records_refused", 403, "records_refused", undefined],
      ["failed", 503, "failed", undefined],
    ] as const) {
      const seen: (string | null)[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { takeStepUp: async () => null },
          accounts: {
            delete: async (headers) => {
              seen.push(headers.get("authorization"));
              return outcome;
            },
          },
        }),
      );
      const response = await remove(app, { authorization: "Bearer t.s" });
      expect(seen).toEqual(["Bearer t.s"]);
      expect(response.status).toBe(status);
      if (body !== undefined) expect(await response.json()).toEqual(body);
      else if (code === undefined) expect(await response.text()).toBe("");
      else {
        expect(response.headers.get("content-type")).toBe("application/problem+json");
        expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      }
    }
  });

  test("a member confirms first, or signs in again when they have no way to confirm", async () => {
    for (const [gate, status, code] of [
      ["passkey_required", 403, "passkey_required"],
      ["sign_in_again", 403, "sign_in_again"],
      ["no_session", 401, "no_session"],
      [null, 204, undefined],
    ] as const) {
      let cleared = 0;
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { takeStepUp: async () => gate },
          clearRecords: async () => {
            cleared += 1;
            return "ok";
          },
          accounts: {
            delete: async (_headers, clear) => {
              await clear?.(ME);
              return "ok";
            },
          },
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async () => ({ ok: false, reason: "none" }),
            confirmed: async () => confirmedClaim,
          },
        }),
      );
      const response = await remove(app, {}, "?records=delete");
      expect([response.status, cleared]).toEqual([status, gate === null ? 1 : 0]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("a member who cannot confirm deletes with a request once it has waited, and is told by mail", async () => {
    for (const [taken, status, code, deletes] of [
      [{ ok: false, reason: "none" }, 403, "passkey_required", 0],
      [{ ok: false, reason: "waiting" }, 403, "deletion_waiting", 0],
      [{ ok: false, reason: "sign_in_again" }, 403, "sign_in_again", 0],
      [{ ok: false, reason: "no_session" }, 401, "no_session", 0],
      [{ ok: true, email: "me@example.com" }, 204, undefined, 1],
      [{ ok: true, email: null }, 204, undefined, 1],
    ] as const) {
      let deleted = 0;
      const told: string[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { takeStepUp: async () => "passkey_required" },
          accounts: {
            delete: async () => {
              deleted += 1;
              return "ok";
            },
          },
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async (_headers, work) =>
              taken.ok
                ? {
                    ...taken,
                    result: await work({
                      begun: false,
                      begunSince: async () => false,
                      request: "asked",
                      lost: new AbortController().signal,
                      commit: async () => ({ request: "asked" }),
                    }),
                  }
                : taken,
            tellDeleted: async (email, finished) => void told.push(`${email} ${finished ? "gone" : "going"}`),
          },
        }),
      );
      const response = await remove(app);
      expect([response.status, deleted]).toEqual([status, deletes]);
      if (code !== undefined) expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      expect(told).toEqual(taken.ok && taken.email !== null ? [`${taken.email} gone`] : []);
    }
  });

  test("one that is not as the member was told deletes nothing, however it was let through", async () => {
    for (const [query, begun, status] of [
      ["?begun=no", true, 409],
      ["?begun=yes", false, 409],
      ["?begun=no", false, 204],
      ["?begun=yes&records=keep", true, 204],
      ["", true, 204],
    ] as const)
      for (const confirmed of [true, false]) {
        let deleted = 0;
        const claim = { ...confirmedClaim, begun };
        const app = internalApi(
          testDeps({
            sessions: signedIn,
            authorizer: { may: async () => "allow" },
            passkeys: { takeStepUp: async () => (confirmed ? null : "passkey_required") },
            accounts: {
              delete: async () => {
                deleted += 1;
                return "ok";
              },
            },
            deletionRequests: {
              ...testDeps().deletionRequests,
              confirmed: async () => claim,
              deleteWith: async (_headers, work) => ({ ok: true, email: null, result: await work(claim) }),
            },
          }),
        );
        const response = await remove(app, {}, query);
        expect([query, response.status, deleted]).toEqual([query, status, status === 204 ? 1 : 0]);
        if (status === 409) expect(((await problemOf(response)) as { code: string }).code).toBe("deletion_changed");
      }
  });

  test("a deletion that began is told, and called over only when it is", async () => {
    for (const [outcome, as] of [
      ["ok", "gone"],
      ["ok_records_left", "gone"],
      ["unfinished", "going"],
      ["unfinished_records_left", "going"],
    ] as const) {
      const told: string[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { takeStepUp: async () => "passkey_required" },
          accounts: { delete: async () => outcome },
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async (_headers, work) => ({
              ok: true,
              email: "me@example.com",
              result: await work({
                begun: false,
                begunSince: async () => false,
                request: "asked",
                lost: new AbortController().signal,
                commit: async () => ({ request: "asked" }),
              }),
            }),
            tellDeleted: async (email, finished) => void told.push(`${email} ${finished ? "gone" : "going"}`),
          },
        }),
      );
      expect((await remove(app, {}, "?records=delete")).ok).toBe(true);
      expect(told).toEqual([`me@example.com ${as}`]);
    }
  });

  test("the records go when asked, and when a deletion that has begun goes on without a word on them", async () => {
    for (const [begun, search, clears] of [
      [false, "", false],
      [false, "?records=keep", false],
      [false, "?records=delete", true],
      [true, "", true],
      [true, "?records=delete", true],
      [true, "?records=keep", false],
    ] as const) {
      for (const taken of [null, "passkey_required"] as const) {
        const given: boolean[] = [];
        const claim = { ...confirmedClaim, begun };
        const purposes: unknown[] = [];
        const app = internalApi(
          testDeps({
            sessions: signedIn,
            authorizer: { may: async () => "allow" },
            passkeys: { takeStepUp: async (_headers, purpose) => (purposes.push(purpose), taken) },
            accounts: { delete: async (_headers, clear) => (given.push(clear !== undefined), "ok") },
            deletionRequests: {
              ...testDeps().deletionRequests,
              confirmed: async () => claim,
              deleteWith: async (_headers, work) => ({ ok: true, email: null, result: await work(claim) }),
            },
          }),
        );
        expect((await remove(app, {}, search)).status).toBe(204);
        expect([begun, search, given]).toEqual([begun, search, [clears]]);
        expect(purposes).toEqual(["account_deletion"]);
      }
    }
  });

  test("a deletion that erases nothing tells nobody", async () => {
    for (const [outcome, status] of [
      ["records_failed", 503],
      ["records_refused", 403],
      ["no_session", 401],
    ] as const) {
      const told: string[] = [];
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          passkeys: { takeStepUp: async () => "passkey_required" },
          accounts: { delete: async () => outcome },
          deletionRequests: {
            ...testDeps().deletionRequests,
            deleteWith: async (_headers, work) => ({
              ok: true,
              email: "me@example.com",
              result: await work({
                begun: false,
                begunSince: async () => false,
                request: "asked",
                lost: new AbortController().signal,
                commit: async () => ({ request: "asked" }),
              }),
            }),
            tellDeleted: async (email, finished) => void told.push(`${email} ${finished ? "gone" : "going"}`),
          },
        }),
      );
      const response = await remove(app, {}, "?records=delete");
      expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([status, outcome]);
      expect(told).toEqual([]);
    }
  });

  test("a deletion request is asked for, read and cancelled as the caller", async () => {
    const times = {
      id: "r1",
      requestedAt: new Date("2026-12-14T23:00:00Z"),
      deletableFrom: new Date("2026-12-17T23:00:00Z"),
      expiresAt: new Date("2026-12-24T23:00:00Z"),
    };
    const iso = {
      id: "r1",
      requestedAt: "2026-12-14T23:00:00.000Z",
      deletableFrom: "2026-12-17T23:00:00.000Z",
      expiresAt: "2026-12-24T23:00:00.000Z",
    };
    const asked: unknown[] = [];
    let pending: typeof times | null = null;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({ action, resource });
            return "allow";
          },
        },
        deletionRequests: {
          ...testDeps().deletionRequests,
          current: async () => ({ request: pending, begun: null }),
          request: async () => {
            const created = pending === null;
            pending = times;
            return { ok: true, created, request: times };
          },
          cancel: async (_headers, id) => {
            const had = pending?.id === id;
            if (had) pending = null;
            return had ? "ok" : "not_found";
          },
        },
      }),
    );
    const call = (method: string, search = "") =>
      app.handle(new Request(`http://backend/me/account/deletion-request${search}`, { method }));
    const none = (await (await call("GET")).json()) as Record<string, unknown>;
    expect(none["request"]).toBeNull();
    expect(none["waitS"]).toBe(72 * 60 * 60);
    expect(none["windowS"]).toBe(7 * 24 * 60 * 60);
    expect((none["deleted"] as string[]).length).toBeGreaterThan(0);
    expect((none["kept"] as string[]).length).toBeGreaterThan(0);
    const first = await call("POST");
    expect([first.status, await first.json()]).toEqual([201, iso]);
    const again = await call("POST");
    expect([again.status, await again.json()]).toEqual([200, iso]);
    expect(((await (await call("GET")).json()) as Record<string, unknown>)["request"]).toEqual(iso);
    expect((await call("DELETE")).status).toBe(422);
    expect((await call("DELETE", "?id=r0")).status).toBe(404);
    expect((await call("DELETE", "?id=r1")).status).toBe(204);
    const gone = await call("DELETE", "?id=r1");
    expect([gone.status, ((await problemOf(gone)) as { code: string }).code]).toEqual([404, "not_found"]);
    expect(new Set(asked.map((a) => JSON.stringify(a)))).toEqual(
      new Set([JSON.stringify({ action: "delete", resource: { kind: "account", id: ME } })]),
    );
  });

  test("a deletion request refused is its problem", async () => {
    for (const [reason, status] of [
      ["sign_in_again", 403],
      ["not_needed", 403],
      ["no_session", 401],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: { may: async () => "allow" },
          deletionRequests: { ...testDeps().deletionRequests, request: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await app.handle(new Request("http://backend/me/account/deletion-request", { method: "POST" }));
      expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([status, reason]);
    }
  });

  test("a deletion confirmation works once, so a retry after a failure asks for a new one", async () => {
    const confirmations = new Set(["Bearer t.s"]);
    let deletes = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        passkeys: {
          takeStepUp: async (headers) =>
            confirmations.delete(headers.get("authorization") ?? "") ? null : "passkey_required",
        },
        accounts: {
          delete: async () => {
            deletes += 1;
            return "failed";
          },
        },
        deletionRequests: { ...testDeps().deletionRequests, deleteWith: async () => ({ ok: false, reason: "none" }) },
      }),
    );
    const first = await remove(app, { authorization: "Bearer t.s" });
    const second = await remove(app, { authorization: "Bearer t.s" });
    expect([first.status, second.status, deletes]).toEqual([503, 403, 1]);
    expect(((await problemOf(second)) as { code: string }).code).toBe("passkey_required");
  });

  test("a session that ends before its confirmation is taken is 401 and deletes nothing", async () => {
    let deletes = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "allow" },
        passkeys: { takeStepUp: async () => "no_session" },
        accounts: {
          delete: async () => {
            deletes += 1;
            return "ok";
          },
        },
      }),
    );
    const response = await remove(app);
    expect([response.status, deletes]).toEqual([401, 0]);
  });

  test("a cookie from another origin is refused before anything runs", async () => {
    const response = await remove(internalApi(testDeps()), {
      cookie: "x=1",
      origin: "https://evil.example",
    });
    expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([
      403,
      "untrusted_origin",
    ]);
  });
});
