// GET and PATCH /me/style: the caller's own look, from their repo; a partial edit keeps the rest.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createStyles, DEFAULT_STYLE } from "../../domains/profile/style.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps, WEB_ORIGIN } from "../../server/http/test-deps/index.ts";
import type { StylesPort } from "./contracts.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const patch = (body: unknown) =>
  new Request("http://backend/me/style", {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN, cookie: "s=1" },
    body: JSON.stringify(body),
  });

function api(styles: StylesPort, signedIn = true, decision: "allow" | "deny" = "allow") {
  return internalApi(
    testDeps({
      sessions: { current: async () => (signedIn ? { did: DID, expiresAt: new Date() } : null) },
      authorizer: { may: async () => decision },
      styles,
    }),
  );
}

function stored(record: unknown) {
  let value = record;
  const styles = createStyles(
    {
      load: async () => ({ ok: true, value }),
      save: async (_did, build) => {
        const built = build(value);
        if (built.ok) value = built.record;
        return { ok: true };
      },
    },
    () => "2026-12-09T00:00:00.000Z",
  );
  return { styles, value: () => value };
}

describe("/me/style", () => {
  test("a member with no record reads the default look", async () => {
    const response = await api(stored(null).styles).handle(new Request("http://backend/me/style"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(DEFAULT_STYLE);
  });

  test("a partial edit sets that field, keeps the other and answers the saved look", async () => {
    const { styles, value } = stored({ typography: "mono" });
    const response = await api(styles).handle(patch({ accent: "violet" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accent: "violet", typography: "mono" });
    expect(value()).toMatchObject({ accent: "violet", typography: "mono" });
  });

  test("a value outside the lists, an unknown field or an empty edit is refused", async () => {
    const { styles, value } = stored(null);
    for (const body of [{ accent: "teal" }, { typography: "comic" }, { colour: "blue" }, {}])
      expect((await api(styles).handle(patch(body))).status).toBe(422);
    expect(value()).toBeNull();
  });

  test("anonymous and denied callers never reach the style operations", async () => {
    let calls = 0;
    const styles: StylesPort = {
      get: async () => {
        calls++;
        return { ok: true, style: DEFAULT_STYLE };
      },
      edit: async () => {
        calls++;
        return { ok: true, style: DEFAULT_STYLE };
      },
    };
    for (const signedIn of [false, true])
      for (const request of [new Request("http://backend/me/style"), patch({ accent: "blue" })])
        expect((await api(styles, signedIn, "deny").handle(request)).status).toBe(signedIn ? 403 : 401);
    expect(calls).toBe(0);
  });

  test("an unavailable authorizer answers 503 and reads nothing", async () => {
    const app = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
        authorizer: { may: async () => "unavailable" },
      }),
    );
    const response = await app.handle(new Request("http://backend/me/style"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "authorization_unavailable" });
  });

  test("each store failure keeps its problem code", async () => {
    for (const [reason, status] of [
      ["session_ended", 401],
      ["scope_missing", 403],
      ["failed", 502],
      ["pds_unreachable", 503],
    ] as const) {
      const app = api({ get: async () => ({ ok: false, reason }), edit: async () => ({ ok: false, reason }) });
      for (const request of [new Request("http://backend/me/style"), patch({ accent: "blue" })]) {
        const response = await app.handle(request);
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ code: reason });
      }
    }
  });

  test("a save that lost the race answers conflict", async () => {
    const app = api({
      get: async () => ({ ok: true, style: DEFAULT_STYLE }),
      edit: async () => ({ ok: false, reason: "conflict" }),
    });
    const response = await app.handle(patch({ typography: "classic" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "conflict" });
  });
});
