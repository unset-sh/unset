// What the client asks for and what a sign-in must have been granted.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope, ScopePermissions } from "@atproto/oauth-scopes";
import {
  ACCOUNT_EMAIL_SCOPE,
  allowsKeyCopy,
  AVATAR_BLOB_SCOPE,
  grantCovers,
  PICTURE_SCOPES,
  REPORT_SCOPE,
  SCOPE,
  SPACES_SCOPE,
} from "./scopes.ts";

describe("scopes", () => {
  test("scopes_parse_all", () => {
    // An authorization server drops a token it cannot parse without an error (@atproto/oauth-provider
    // request-manager.ts), so a token the pinned parser refuses would silently never be granted.
    expect(SCOPE.split(" ").filter((token) => !isAtprotoOauthScope(token))).toEqual([]);
    expect(SCOPE).not.toMatch(/transition:/);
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

  test("only_the_collections_written_today_png_webp_and_key_copy_uploads_the_spaces_set_and_the_email_are_asked_for", () => {
    expect(SCOPE).toBe(
      "atproto repo:sh.unset.actor.profile repo:sh.unset.actor.page repo:sh.unset.card blob:image/png " +
        `blob:image/webp repo:sh.unset.embed.image blob:application/json ${SPACES_SCOPE} ${ACCOUNT_EMAIL_SCOPE} ` +
        REPORT_SCOPE,
    );
    expect(new ScopePermissions(SCOPE.split(" ")).allowsBlob({ mime: "application/json" })).toBe(true);
  });

  test("allowsKeyCopy_only_with_a_json_blob_scope", () => {
    expect(allowsKeyCopy(SCOPE)).toBe(true);
    expect(allowsKeyCopy(`atproto ${SPACES_SCOPE} blob:image/webp`)).toBe(false);
    expect(allowsKeyCopy("")).toBe(false);
  });

  test("the_report_scope_allows_createReport_to_any_service_and_no_other_call", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    const aud = "did:plc:4ngex5buz33z3wmgznkempms#atproto_labeler";
    expect(permissions.allowsRpc({ aud, lxm: "com.atproto.moderation.createReport" })).toBe(true);
    expect(permissions.allowsRpc({ aud, lxm: "tools.ozone.moderation.emitEvent" })).toBe(false);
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
