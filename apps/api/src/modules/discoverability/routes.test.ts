// The Search and AI routes through the internal API, over the real operations (domains/profile/discoverability.ts)
// and an in-memory store: who may read and change the choices, each refusal, and what the listing names.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../../domains/authz/index.ts";
import { type Did, type Handle, type HandleVerdict, parseDid } from "../../domains/identity/index.ts";
import {
  createDiscoverability,
  type Discoverability,
  DISCOVERABILITY_OFF,
  type DiscoverabilityStore,
  isAllOff,
} from "../../domains/profile/discoverability.ts";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const THIRD = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };

const memoryStore = (rows: Map<Did, Discoverability>): DiscoverabilityStore => ({
  get: async (did) => rows.get(did) ?? DISCOVERABILITY_OFF,
  save: async (did, value) => {
    if (isAllOff(value)) rows.delete(did);
    else rows.set(did, value);
  },
  optedIn: async (kind, limit) =>
    [...rows]
      .filter(([, value]) => (kind === "search-engines" ? value.searchEngines : value.aiSearch))
      .map(([did]) => did)
      .toSorted()
      .slice(0, limit),
});

type Setup = {
  rows?: Map<Did, Discoverability>;
  recorded?: Did[];
  recordOk?: boolean;
  decisions?: Partial<Record<Did, Decision>>;
  verdicts?: Partial<Record<Did, HandleVerdict>>;
  routeDecision?: Decision;
};

function app(setup: Setup = {}) {
  const rows = setup.rows ?? new Map();
  const discoverability = createDiscoverability({
    store: memoryStore(rows),
    recordPageLevel: async (did) => {
      setup.recorded?.push(did);
      return setup.recordOk ?? true;
    },
    readableBySignedOut: async (did) => setup.decisions?.[did] ?? "allow",
    handleOf: async (did) => setup.verdicts?.[did] ?? { status: "invalid", checkedAt: 0 },
  });
  return internalApi(
    testDeps({
      sessions: signedIn,
      discoverability,
      authorizer: { may: async () => setup.routeDecision ?? "allow" },
    }),
  );
}

const put = (api: ReturnType<typeof app>, body: unknown) =>
  api.handle(
    new Request("http://backend/me/discoverability", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const read = (api: ReturnType<typeof app>) => api.handle(new Request("http://backend/me/discoverability"));
const listing = (api: ReturnType<typeof app>, kind: string) =>
  api.handle(new Request(`http://backend/discoverable-profiles?for=${kind}`));

describe("GET and PUT /me/discoverability", () => {
  test("both switches start off, a save is read back trimmed, and all off forgets it", async () => {
    const rows = new Map<Did, Discoverability>();
    const api = app({ rows });
    expect(await (await read(api)).json()).toEqual({ searchEngines: false, aiSearch: false });
    const saved = await put(api, { searchEngines: true, aiSearch: true, title: "  Ada  ", description: "" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ searchEngines: true, aiSearch: true, title: "Ada" });
    expect(await (await read(api)).json()).toEqual({ searchEngines: true, aiSearch: true, title: "Ada" });
    expect((await put(api, { searchEngines: false, aiSearch: false })).status).toBe(200);
    expect(rows.size).toBe(0);
  });

  test("turning a listing on records the page's level first; a failure there saves nothing", async () => {
    const recorded: Did[] = [];
    const rows = new Map<Did, Discoverability>();
    expect((await put(app({ rows, recorded }), { searchEngines: false, aiSearch: false, title: "T" })).status).toBe(
      200,
    );
    expect(recorded).toEqual([]);
    const refused = await put(app({ rows, recorded, recordOk: false }), { searchEngines: true, aiSearch: false });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { code: string }).code).toBe("authorization_unavailable");
    expect(recorded).toEqual([ME]);
    expect(rows.get(ME)?.searchEngines).toBe(false);
  });

  test("a text past its limit or with a control character is refused by field", async () => {
    const api = app();
    for (const [body, field, code] of [
      [{ title: "x".repeat(71) }, "title", "text_too_long"],
      [{ description: "x".repeat(201) }, "description", "text_too_long"],
      [{ title: "a\u0007b" }, "title", "text_invalid"],
      [{ title: "a‮b" }, "title", "text_invalid"],
      [{ description: "line\nbreak" }, "description", "text_invalid"],
    ] as const) {
      const response = await put(api, { searchEngines: true, aiSearch: false, ...body });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code, field });
    }
    // 70 code points fit, even outside the Basic Multilingual Plane.
    expect((await put(api, { searchEngines: true, aiSearch: false, title: "😀".repeat(70) })).status).toBe(200);
  });

  test("a body that is not the full resource is refused before anything runs", async () => {
    const response = await put(app(), { searchEngines: true });
    expect(response.status).toBe(422);
  });

  test("the authorizer decides: deny is 403, no decision is 503, no session is 401", async () => {
    expect((await read(app({ routeDecision: "deny" }))).status).toBe(403);
    expect((await put(app({ routeDecision: "unavailable" }), { searchEngines: true, aiSearch: true })).status).toBe(
      503,
    );
    const anonymous = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await read(anonymous)).status).toBe(401);
  });
});

describe("GET /discoverable-profiles", () => {
  const ON: Discoverability = { searchEngines: true, aiSearch: true, title: "", description: "" };

  test("names opted-in members whose page is public, by verified handle when there is one", async () => {
    const rows = new Map<Did, Discoverability>([
      [ME, ON],
      [OTHER, { ...ON, aiSearch: false }],
      [THIRD, ON],
    ]);
    const api = app({
      rows,
      decisions: { [THIRD]: "deny" },
      verdicts: { [ME]: { status: "verified", handle: "ada.example.com" as Handle, checkedAt: 0 } },
    });
    const engines = await listing(api, "search-engines");
    expect(engines.status).toBe(200);
    expect(await engines.json()).toEqual({ data: [{ did: ME, handle: "ada.example.com" }, { did: OTHER }] });
    expect(await (await listing(api, "ai-search")).json()).toEqual({
      data: [{ did: ME, handle: "ada.example.com" }],
    });
  });

  test("a member whose handle cannot be checked now is left out", async () => {
    const api = app({ rows: new Map([[ME, ON]]), verdicts: { [ME]: { status: "unavailable" } } });
    expect(await (await listing(api, "ai-search")).json()).toEqual({ data: [] });
  });

  test("a decision the authorizer cannot give fails the whole listing", async () => {
    const api = app({
      rows: new Map([
        [ME, ON],
        [OTHER, ON],
      ]),
      decisions: { [OTHER]: "unavailable" },
    });
    const response = await listing(api, "search-engines");
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("authorization_unavailable");
  });

  test("needs no session, and an unknown listing is refused", async () => {
    const anonymous = internalApi(
      testDeps({
        sessions: { current: async () => null },
        discoverability: { listed: async () => ({ ok: true, members: [] }) },
      }),
    );
    expect((await listing(anonymous, "ai-search")).status).toBe(200);
    expect((await listing(anonymous, "training")).status).toBe(422);
  });
});
