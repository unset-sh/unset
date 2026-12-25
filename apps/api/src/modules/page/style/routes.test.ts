// GET and PATCH /me/style: the caller's own look, from their repo; a partial edit keeps the rest.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { createStyles, DEFAULT_STYLE } from "../../../shared/documents/style.ts";
import { createVersionedRecord } from "../../../shared/documents/record-store.ts";
import { internalApi } from "../../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../../app-tests/test-deps/index.ts";
import type { StyleDeps } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const patch = (body: unknown) =>
  new Request("http://backend/me/style", {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN, cookie: "s=1" },
    body: JSON.stringify(body),
  });

function api(styles: StyleDeps["styles"], signedIn = true, decision: "allow" | "deny" = "allow") {
  return internalApi(
    testDeps({
      sessions: { current: async () => (signedIn ? { did: DID, expiresAt: new Date() } : null) },
      authorizer: { may: async () => decision },
      styles,
    }),
  );
}

/** A member's look in the page they have, or none and no page when `record` is null. */
function stored(record: Record<string, unknown> | null) {
  let page: Record<string, unknown> | null =
    record === null ? null : { $type: "sh.unset.actor.page", cards: [], style: record };
  const styles = createStyles(
    {
      latestCommit: async () => ({ ok: true, cid: "head" }),
      loadPage: async () => ({ ok: true, value: page }),
      applyWrites: async (_did, [write]) => {
        page = { ...write?.record };
        return { ok: true, records: [] };
      },
    },
    createVersionedRecord({
      load: async () => ({ ok: true, value: null, cid: null }),
      save: async () => {
        throw new Error("nothing writes the earlier record");
      },
    }),
  );
  return { styles, value: () => page?.style, page: () => page };
}

const versionOf = async (app: ReturnType<typeof api>) => {
  const read = await app.handle(new Request("http://backend/me/style"));
  return ((await read.json()) as { cid: string }).cid;
};

describe("/me/style", () => {
  test("a member with no record reads the default look", async () => {
    const response = await api(stored(null).styles).handle(new Request("http://backend/me/style"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...DEFAULT_STYLE, cid: "" });
  });

  test("a partial edit sets that field, keeps the other and answers the saved look", async () => {
    const { styles, value } = stored({ typography: "mono" });
    const app = api(styles);
    const response = await app.handle(patch({ accent: "violet", cid: await versionOf(app) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accent: "violet", typography: "mono", cid: await versionOf(app) });
    expect(value()).toMatchObject({ accent: "violet", typography: "mono" });
  });

  test("a member without a page is told to make one first, and gets none", async () => {
    const { styles, page } = stored(null);
    const response = await api(styles).handle(patch({ accent: "violet", cid: "" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "no_page" });
    expect(page()).toBeNull();
  });

  test("a value outside the lists, an unknown field or an empty edit is refused", async () => {
    const { styles, value } = stored({});
    for (const body of [{ accent: "teal" }, { typography: "comic" }, { colour: "blue" }, {}].map((edit) => ({
      ...edit,
      cid: "",
    })))
      expect((await api(styles).handle(patch(body))).status).toBe(422);
    expect(value()).toEqual({});
  });

  test("an edit names the version it was chosen over: without one it is refused, with an old one it conflicts", async () => {
    const { styles, value } = stored({ accent: "rose" });
    const app = api(styles);
    expect((await app.handle(patch({ accent: "blue" }))).status).toBe(422);
    const cid = await versionOf(app);
    expect((await app.handle(patch({ accent: "blue", cid }))).status).toBe(200);
    const late = await app.handle(patch({ accent: "green", cid }));
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ code: "conflict" });
    expect(value()).toMatchObject({ accent: "blue" });
  });

  test("anonymous and denied callers never reach the style operations", async () => {
    let calls = 0;
    const styles: StyleDeps["styles"] = {
      get: async () => {
        calls++;
        return { ok: true, style: { ...DEFAULT_STYLE, cid: "" } };
      },
      edit: async () => {
        calls++;
        return { ok: true, style: { ...DEFAULT_STYLE, cid: "" } };
      },
    };
    for (const signedIn of [false, true])
      for (const request of [new Request("http://backend/me/style"), patch({ accent: "blue", cid: "" })])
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
      for (const request of [new Request("http://backend/me/style"), patch({ accent: "blue", cid: "" })]) {
        const response = await app.handle(request);
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ code: reason });
      }
    }
  });

  test("a save that lost the race answers conflict", async () => {
    const app = api({
      get: async () => ({ ok: true, style: { ...DEFAULT_STYLE, cid: "" } }),
      edit: async () => ({ ok: false, reason: "conflict" }),
    });
    const response = await app.handle(patch({ typography: "classic", cid: "" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "conflict" });
  });
});
