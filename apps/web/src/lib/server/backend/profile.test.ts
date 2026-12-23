import { describe, expect, test } from "vitest";
import { TOKEN, deadline, over, problem, respondWith } from "./accounts-test-fixtures.ts";

const DID = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const DRAFT = "0193b2a8-0000-7000-8000-000000000001";
const STYLE = { accent: "green", typography: "mono" };
const PREFERENCES = {
  friendRequests: "followers",
  followerCount: "friends",
  publicFollows: true,
  publicFriends: false,
};

describe("backend profile characterization", () => {
  test("preferences reads all choices with the supplied session and deadline", async () => {
    const { accounts, seen } = over(200, PREFERENCES);
    const signal = deadline();
    expect(await accounts.preferences(TOKEN, signal)).toEqual({ ok: true, preferences: PREFERENCES });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/preferences",
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("setPreferences sends only edited choices and preserves the full answer", async () => {
    const { accounts, seen } = over(200, PREFERENCES);
    const signal = deadline();
    expect(await accounts.setPreferences(TOKEN, { publicFollows: true }, signal)).toEqual({
      ok: true,
      preferences: PREFERENCES,
    });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/preferences", method: "PATCH" });
    expect(seen[0]?.body).toEqual({ publicFollows: true });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("preference reads and writes retain their privacy refusal codes", async () => {
    const ended = over(401, problem(401, "no_session")).accounts;
    const expected = { ok: false, code: "login.session_ended", sessionEnded: true };
    expect(await ended.preferences(TOKEN, deadline())).toEqual(expected);
    expect(await ended.setPreferences(TOKEN, { publicFollows: true }, deadline())).toEqual(expected);
    expect(await over(403, problem(403, "scope_missing")).accounts.preferences(TOKEN, deadline())).toEqual({
      ok: false,
      code: "privacy.sign_in_again",
    });
    expect(
      await over(503, problem(503, "authorization_unavailable")).accounts.setPreferences(
        TOKEN,
        { publicFollows: true },
        deadline(),
      ),
    ).toEqual({ ok: false, code: "privacy.unavailable" });
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    await expect(failed.preferences(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(failed.setPreferences(TOKEN, { publicFollows: true }, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("style reads the member's look with the supplied session and deadline", async () => {
    const { accounts, seen } = over(200, STYLE);
    const signal = deadline();
    expect(await accounts.style(TOKEN, signal)).toEqual({ ok: true, style: STYLE });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/style", method: "GET", body: undefined });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("setStyle sends only the edited field, over the version it was chosen on, and keeps the saved look", async () => {
    const { accounts, seen } = over(200, STYLE);
    expect(await accounts.setStyle(TOKEN, { accent: "blue", cid: "cid" }, deadline())).toEqual({
      ok: true,
      style: STYLE,
    });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/style", method: "PATCH" });
    expect(seen[0]?.body).toEqual({ accent: "blue", cid: "cid" });
  });

  test("style refusals map to codes a page can show", async () => {
    for (const [status, code, expected] of [
      [401, "session_ended", "login.session_ended"],
      [403, "scope_missing", "style.sign_in_again"],
      [403, "forbidden", "profile.forbidden"],
      [409, "conflict", "style.conflict"],
      [422, "invalid_request", "prefs.invalid"],
      [502, "failed", "style.unavailable"],
      [503, "pds_unreachable", "style.unavailable"],
      [503, "authorization_unavailable", "service.unavailable"],
    ] as const) {
      const refused = await over(status, problem(status, code)).accounts.setStyle(
        TOKEN,
        { accent: "blue", cid: "cid" },
        deadline(),
      );
      expect(refused).toMatchObject({ ok: false, code: expected });
    }
    const failed = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    }).accounts;
    await expect(failed.style(TOKEN, deadline())).rejects.toThrow("service.unavailable");
  });

  test("publicProfile forwards the signed-in preview and separates restricted metadata", async () => {
    const profile = { did: DID, handle: "fixture.invalid", avatar: "bafysyntheticavatar" };
    const search = { indexable: false };
    const style = { accent: "rose", typography: "classic" };
    const { accounts, seen } = over(200, { ...profile, cards: [], search, style, restricted: true, unpublished: true });
    const signal = deadline();
    expect(await accounts.publicProfile(DID, signal, TOKEN, "friends")).toEqual({
      ok: true,
      profile,
      cards: [],
      search,
      style,
      restricted: true,
      unpublished: true,
    });
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/profile?as=friends`,
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("visibility keeps a false chosen flag and the setter's unmoved count", async () => {
    const signal = deadline();
    const read = over(200, { visibility: "chosen", chosen: false });
    expect(await read.accounts.visibility(TOKEN, signal)).toEqual({ ok: true, visibility: "chosen", chosen: false });
    expect(read.seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/page", method: "GET", body: undefined });
    expect(read.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(read.seen[0]?.headers.has("cookie")).toBe(false);
    expect(read.seen[0]?.signal).toBe(signal);
    for (const unmoved of [0, 2]) {
      const saved = over(200, { visibility: "friends", unmoved });
      expect(await saved.accounts.setVisibility(TOKEN, "friends", signal)).toEqual({
        ok: true,
        visibility: "friends",
        unmoved,
      });
      expect(saved.seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/page", method: "PATCH" });
      expect(saved.seen[0]?.body).toEqual({ visibility: "friends" });
      expect(saved.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(saved.seen[0]?.headers.has("cookie")).toBe(false);
      expect(saved.seen[0]?.signal).toBe(signal);
    }
  });

  test("a level saved with its audience copies late keeps saying so", async () => {
    const saved = over(200, { visibility: "public", late: true });
    expect(await saved.accounts.setVisibility(TOKEN, "public", deadline())).toEqual({
      ok: true,
      visibility: "public",
      late: true,
    });
  });

  test("editProfile preserves an avatar draft and explicit removal", async () => {
    for (const avatar of [DRAFT, null]) {
      const profile = { did: DID };
      const { accounts, seen } = over(200, profile);
      const signal = deadline();
      expect(await accounts.editProfile(TOKEN, { avatar, cid: "cid" }, signal)).toEqual({ ok: true, profile });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/profile", method: "PATCH" });
      expect(seen[0]?.body).toEqual({ avatar, cid: "cid" });
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
      expect(seen[0]?.signal).toBe(signal);
    }
  });

  test("avatar refusals map without adding avatar to the returned field allow-list", async () => {
    for (const { code, expected } of [
      { code: "image_draft_missing", expected: "picture.unavailable" },
      { code: "image_too_large", expected: "picture.too_large" },
    ]) {
      const { accounts } = over(400, { ...problem(400, code), field: "avatar" });
      expect(await accounts.editProfile(TOKEN, { avatar: DRAFT, cid: "" }, deadline())).toEqual({
        ok: false,
        code: expected,
      });
    }
  });

  test("search-choice refusals retain description but filter unrelated profile fields", async () => {
    const choices = { searchEngines: false, aiSearch: false, description: "Synthetic description" };
    const allowed = over(400, { ...problem(400, "text_too_long"), field: "description" }).accounts;
    expect(await allowed.setSearchChoices(TOKEN, choices, deadline())).toEqual({
      ok: false,
      code: "profile.too_long",
      field: "description",
    });
    const unrelated = over(400, { ...problem(400, "text_too_long"), field: "displayName" }).accounts;
    expect(await unrelated.setSearchChoices(TOKEN, choices, deadline())).toEqual({
      ok: false,
      code: "profile.too_long",
    });
  });

  test("profile reads, mutations and public listings throw on failed fetches", async () => {
    const { accounts } = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    await expect(accounts.profile(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.editProfile(TOKEN, { avatar: null, cid: "" }, deadline())).rejects.toThrow(
      "service.unavailable",
    );
    await expect(accounts.listedMembers("ai-search", deadline())).rejects.toThrow("service.unavailable");
  });
});
