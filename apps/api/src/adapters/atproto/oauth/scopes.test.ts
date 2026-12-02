// What the client asks for and what a sign-in must have been granted.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope, ScopePermissions } from "@atproto/oauth-scopes";
import { ACCOUNT_EMAIL_SCOPE, AVATAR_BLOB_SCOPE, grantCovers, PICTURE_SCOPES, SCOPE, SPACE_SCOPE } from "./scopes.ts";

describe("scopes", () => {
  test("scopes_parse_all", () => {
    // An authorization server drops a token it cannot parse without an error (@atproto/oauth-provider
    // request-manager.ts), so a token the pinned parser refuses would silently never be granted.
    // The space permission is newer than the pinned parser (0.5.16; @atproto/oauth-scopes 0.6.0 adds `space:`). A PDS
    // without spaces drops it, and making a card private answers scope_missing there, which the save reports.
    expect(SCOPE.split(" ").filter((token) => !isAtprotoOauthScope(token))).toEqual([SPACE_SCOPE]);
    expect(SCOPE).not.toMatch(/transition:|include:/);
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

  test("only_the_collections_written_today_png_and_webp_uploads_the_private_space_and_the_email_are_asked_for", () => {
    expect(SCOPE).toBe(
      "atproto repo:sh.unset.actor.profile repo:sh.unset.actor.page repo:sh.unset.card blob:image/png " +
        "blob:image/webp repo:sh.unset.embed.image space:sh.unset.space.private?collection=sh.unset.actor.page" +
        "&collection=sh.unset.card&collection=sh.unset.embed.image&manage=create account:email",
    );
  });

  test("the_email_scope_reads_the_email_and_changes_nothing", () => {
    // getSession leaves emailConfirmed out unless the grant allows this (PDS getSession.ts `output()`).
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsAccount({ attr: "email", action: "read" })).toBe(true);
    expect(permissions.allowsAccount({ attr: "email", action: "manage" })).toBe(false);
    expect(permissions.allowsAccount({ attr: "repo", action: "read" })).toBe(false);
  });

  test("grantCovers_a_grant_from_before_the_email_scope", () => {
    // Asked for, not required: a session granted before it was asked for still starts, and its email reads as unknown.
    const before = SCOPE.split(" ")
      .filter((token) => token !== ACCOUNT_EMAIL_SCOPE)
      .join(" ");
    expect(new ScopePermissions(before.split(" ")).allowsAccount({ attr: "email", action: "read" })).toBe(false);
    expect(grantCovers(before)).toEqual({ ok: true });
  });

  test("the_blob_scopes_allow_png_and_webp_uploads_and_nothing_else", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsBlob({ mime: "image/png" })).toBe(true);
    expect(permissions.allowsBlob({ mime: "image/webp" })).toBe(true);
    expect(permissions.allowsBlob({ mime: "image/jpeg" })).toBe(false);
    expect(permissions.allowsRepo({ collection: "sh.unset.embed.image", action: "create" })).toBe(true);
  });

  test("grantCovers_a_grant_from_before_the_blob_and_picture_scopes", () => {
    // The avatar and card pictures are optional: a session granted before they were asked for still starts.
    const before = SCOPE.split(" ")
      .filter((token) => token !== AVATAR_BLOB_SCOPE && !(PICTURE_SCOPES as readonly string[]).includes(token))
      .join(" ");
    expect(new ScopePermissions(before.split(" ")).allowsBlob({ mime: "image/png" })).toBe(false);
    expect(new ScopePermissions(before.split(" ")).allowsBlob({ mime: "image/webp" })).toBe(false);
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
