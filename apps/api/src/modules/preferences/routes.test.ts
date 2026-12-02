// GET and PATCH /me/preferences: the caller's own, from their private space; a partial edit keeps the rest.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps, WEB_ORIGIN } from "../../server/test-deps.ts";
import type { Did } from "../../domains/identity/index.ts";
import { createPreferences, readPreferences } from "../../domains/profile/preferences.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const WEB = WEB_ORIGIN;

function app(stored: unknown) {
  let record = stored;
  const preferences = createPreferences(
    {
      load: async () => ({ ok: true, value: record }),
      save: async (_did, value) => {
        record = value;
        return { ok: true };
      },
    },
    () => "2026-12-02T00:00:00Z",
  );
  const api = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      preferences,
    }),
  );
  return { api, stored: () => record };
}

describe("/me/preferences", () => {
  test("a member with no record reads the defaults", async () => {
    const response = await app(null).api.handle(new Request("http://backend/me/preferences"));
    expect(await response.json()).toEqual(readPreferences(null));
  });

  test("a partial edit sets those fields and keeps the others", async () => {
    const { api, stored } = app({ $type: "sh.unset.actor.preferences", theme: "light", follows: "anyone" });
    const response = await api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ followerCount: "chosen", publicFollows: true }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ follows: "anyone", followerCount: "chosen", publicFollows: true });
    expect(stored()).toMatchObject({ theme: "light", followerCount: "chosen" });
  });

  test("a value outside the lexicon is refused as invalid_request", async () => {
    const response = await app(null).api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ followerCount: "everyone" }),
      }),
    );
    expect(response.status).toBe(422);
  });
});
