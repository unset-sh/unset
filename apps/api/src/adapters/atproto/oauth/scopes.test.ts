// P2.04 (scopes.ts): what the client asks for and what a sign-in must have been granted.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope, ScopePermissions } from "@atproto/oauth-scopes";
import { AVATAR_BLOB_SCOPE, grantCovers, SCOPE } from "./scopes.ts";

describe("scopes", () => {
  test("scopes_parse_all", () => {
    // An authorization server drops a token it cannot parse without an error (@atproto/oauth-provider
    // request-manager.ts), so a token the pinned parser refuses would silently never be granted.
    expect(SCOPE.split(" ").filter((token) => !isAtprotoOauthScope(token))).toEqual([]);
    expect(SCOPE).not.toMatch(/transition:|include:|account:email/);
  });

  test("grantCovers_what_we_ask_for", () => {
    expect(grantCovers(SCOPE)).toEqual({ ok: true });
  });

  test("grantCovers_missing_atproto_and_writes", () => {
    expect(grantCovers("repo:sh.unset.actor.profile?action=create")).toEqual({
      ok: false,
      missing: [
        "atproto",
        "repo:sh.unset.actor.profile?action=update",
        "repo:sh.unset.actor.profile?action=delete",
        ...["create", "update", "delete"].map((action) => `repo:sh.unset.actor.page?action=${action}`),
        ...["create", "update", "delete"].map((action) => `repo:sh.unset.card?action=${action}`),
      ],
    });
  });

  test("grantCovers_a_grant_from_before_the_page_and_cards_as_missing_them", () => {
    // A member who signed in when only the profile was asked for consents again for the page and the cards.
    expect(grantCovers("atproto repo:sh.unset.actor.profile")).toMatchObject({
      ok: false,
      missing: expect.arrayContaining(["repo:sh.unset.actor.page?action=update", "repo:sh.unset.card?action=create"]),
    });
  });

  test("only_the_collections_written_today_and_png_uploads_are_asked_for", () => {
    expect(SCOPE).toBe(
      "atproto repo:sh.unset.actor.profile repo:sh.unset.actor.page repo:sh.unset.card blob:image/png",
    );
  });

  test("the_blob_scope_allows_png_uploads_and_nothing_else", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsBlob({ mime: "image/png" })).toBe(true);
    expect(permissions.allowsBlob({ mime: "image/jpeg" })).toBe(false);
  });

  test("grantCovers_a_grant_from_before_the_blob_scope", () => {
    // The avatar upload is optional: a session granted before it was asked for still starts.
    const before = SCOPE.split(" ")
      .filter((token) => token !== AVATAR_BLOB_SCOPE)
      .join(" ");
    expect(new ScopePermissions(before.split(" ")).allowsBlob({ mime: "image/png" })).toBe(false);
    expect(grantCovers(before)).toEqual({ ok: true });
  });

  test("grantCovers_a_wider_grant_from_before_the_trim", () => {
    // A session that was granted the library and gallery collections too still starts: coverage needs at least this.
    const wider = `${SCOPE} repo:sh.unset.embed.image repo:sh.unset.gallery`;
    expect(grantCovers(wider)).toEqual({ ok: true });
  });

  test("grantCovers_another_collection_grants_nothing", () => {
    expect(grantCovers("atproto repo:app.bsky.feed.post")).toMatchObject({ ok: false });
    expect(grantCovers("")).toMatchObject({ ok: false });
  });
});
