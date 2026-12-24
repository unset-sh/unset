import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { type NotificationId, PAGE_LIMIT } from "../../shared/notifications.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";

describe("the caller's notification inbox", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const FIRST = "00000000-0000-4000-8000-000000000001" as NotificationId;
  const SECOND = "00000000-0000-4000-8000-000000000002" as NotificationId;
  const NEXT = `1766000000000000_${SECOND}`;
  const SENT = new Date("2026-11-28T06:30:25.000Z");
  const routes = [
    ["GET", "/me/notifications", undefined, "read_notifications"],
    ["POST", "/me/notifications/seen", { upTo: FIRST }, "manage_notifications"],
    ["POST", "/me/notifications/dismissals", { ids: [FIRST] }, "manage_notifications"],
    ["POST", "/me/notifications/dismissals", { upTo: FIRST }, "manage_notifications"],
  ] as const;
  const send = (app: ReturnType<typeof internalApi>, method: string, path: string, body?: unknown) =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
    );

  test("every route asks about the caller's own account, and a refusal reaches no inbox", async () => {
    for (const [decision, status, code] of [
      ["deny", 403, "forbidden"],
      ["unavailable", 503, "authorization_unavailable"],
    ] as const) {
      const asked: unknown[] = [];
      // testDeps' notifications fail the test if called, so reaching one fails here.
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: {
            may: async (_principal, action, resource) => {
              asked.push({ action, resource });
              return decision;
            },
          },
        }),
      );
      for (const [method, path, body] of routes) {
        const response = await send(app, method, path, body);
        expect({
          path,
          status: response.status,
          code: ((await problemOf(response)) as { code: string }).code,
        }).toEqual({ path, status, code });
      }
      expect(asked).toEqual(
        routes.map(([, , , action]) => ({
          action,
          resource: { kind: "account", id: ME },
        })),
      );
    }
  });

  test("without a session, every route is 401 before the authorizer is asked", async () => {
    const app = internalApi(testDeps({ sessions: { current: async () => null } }));
    for (const [method, path, body] of routes) expect((await send(app, method, path, body)).status).toBe(401);
  });

  test("the list is the newest page, with a cursor only when older entries exist", async () => {
    const limits: number[] = [];
    const entries = [
      {
        id: FIRST,
        reason: "friend_request",
        topic: "ada.unset.sh",
        about: parseDid(`did:plc:${"a".repeat(24)}`) as Did,
        text: null,
        plugin: null,
        place: null,
        sentAt: SENT,
        own: false,
        seen: false,
      },
      {
        id: SECOND,
        reason: "community_accepted",
        topic: "riders.c.unset.test",
        about: null,
        community: parseDid(`did:plc:${"g".repeat(24)}`) as Did,
        text: null,
        plugin: null,
        place: null,
        sentAt: SENT,
        own: false,
        seen: true,
      },
      {
        id: SECOND,
        reason: "account_deletion_requested",
        topic: null,
        about: null,
        text: null,
        plugin: null,
        place: null,
        sentAt: SENT,
        own: true,
        seen: true,
      },
    ] as const;
    for (const more of [true, false]) {
      limits.length = 0;
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          notifications: {
            list: async (_headers, limit) => {
              limits.push(limit);
              return { ok: true, list: { entries, count: 1, next: more ? NEXT : null, waiting: false } };
            },
          },
        }),
      );
      const response = await send(app, "GET", "/me/notifications?limit=2");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: entries.map(({ about, own, ...entry }) => ({
          ...entry,
          ...(own ? { own } : {}),
          ...(about === null ? {} : { member: about }),
          sentAt: SENT.toISOString(),
        })),
        count: 1,
        ...(more ? { cursor: NEXT } : {}),
      });
      expect((await send(app, "GET", "/me/notifications")).status).toBe(200);
      expect(limits).toEqual([2, PAGE_LIMIT]);
    }
  });

  test("the cursor is passed back to the inbox, and one of another shape never reaches it", async () => {
    const afters: (string | undefined)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          list: async (_headers, _limit, after) => {
            afters.push(after);
            return { ok: true, list: { entries: [], count: 0, next: null, waiting: false } };
          },
        },
      }),
    );
    expect((await send(app, "GET", `/me/notifications?cursor=${NEXT}`)).status).toBe(200);
    for (const other of ["nope", SECOND, `-1_${SECOND}`, `${"9".repeat(18)}_${SECOND}`])
      expect((await send(app, "GET", `/me/notifications?cursor=${other}`)).status).toBe(422);
    expect(afters).toEqual([NEXT]);
  });

  test("a limit outside 1 to the page size never reaches the inbox", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const limit of [0, PAGE_LIMIT + 1, "x"]) {
      const response = await send(app, "GET", `/me/notifications?limit=${limit}`);
      expect({ limit, status: response.status }).toEqual({
        limit,
        status: 422,
      });
    }
  });

  test("seen and dismissals answer 204 and reach the matching operation", async () => {
    const calls: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          markSeen: async (_headers, upTo) => {
            calls.push(["markSeen", upTo]);
            return { ok: true };
          },
          dismiss: async (_headers, ids) => {
            calls.push(["dismiss", ids]);
            return { ok: true };
          },
          dismissUpTo: async (_headers, upTo) => {
            calls.push(["dismissUpTo", upTo]);
            return { ok: true };
          },
        },
      }),
    );
    for (const [method, path, body] of routes.slice(1)) {
      const response = await send(app, method, path, body);
      expect({ path, status: response.status }).toEqual({ path, status: 204 });
    }
    expect(calls).toEqual([
      ["markSeen", FIRST],
      ["dismiss", [FIRST]],
      ["dismissUpTo", FIRST],
    ]);
  });

  test("a body that is not one of the two shapes never reaches the inbox", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const [path, body] of [
      ["/me/notifications/seen", {}],
      ["/me/notifications/seen", { upTo: "not-a-uuid" }],
      ["/me/notifications/dismissals", {}],
      ["/me/notifications/dismissals", { ids: [] }],
      ["/me/notifications/dismissals", { ids: ["not-a-uuid"] }],
      ["/me/notifications/dismissals", { ids: Array.from({ length: PAGE_LIMIT + 1 }, () => FIRST) }],
    ] as const) {
      const response = await send(app, "POST", path, body);
      expect({ path, body, status: response.status }).toEqual({
        path,
        body,
        status: 422,
      });
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a dismissal naming both ids and upTo deletes only the named ids", async () => {
    // Elysia drops the key the matched shape does not name, so `upTo` never widens a dismissal of named ids.
    const calls: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          dismiss: async (_headers, ids) => {
            calls.push(["dismiss", ids]);
            return { ok: true };
          },
        },
      }),
    );
    const response = await send(app, "POST", "/me/notifications/dismissals", {
      ids: [FIRST],
      upTo: SECOND,
    });
    expect(response.status).toBe(204);
    expect(calls).toEqual([["dismiss", [FIRST]]]);
  });

  test("a session gone by the time the inbox reads it is 401, and an id the inbox refuses is 422", async () => {
    for (const [reason, status, code] of [
      ["no_session", 401, "no_session"],
      ["invalid", 422, "invalid_request"],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          notifications: {
            markSeen: async () => ({ ok: false, reason }),
            dismissUpTo: async () => ({ ok: false, reason }),
          },
        }),
      );
      for (const [path, body] of [
        ["/me/notifications/seen", { upTo: FIRST }],
        ["/me/notifications/dismissals", { upTo: FIRST }],
      ] as const) {
        const response = await send(app, "POST", path, body);
        expect({ path, status: response.status }).toEqual({ path, status });
        expect(((await problemOf(response)) as { code: string }).code).toBe(code);
      }
    }
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        notifications: {
          list: async () => ({ ok: false, reason: "no_session" }),
          dismiss: async () => ({ ok: false, reason: "no_session" }),
        },
      }),
    );
    expect((await send(app, "GET", "/me/notifications")).status).toBe(401);
    expect(
      (
        await send(app, "POST", "/me/notifications/dismissals", {
          ids: [FIRST],
        })
      ).status,
    ).toBe(401);
  });
});
