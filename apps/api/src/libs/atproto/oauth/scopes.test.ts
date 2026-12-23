// What the client asks for and what a sign-in must have been granted.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope, ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { sh } from "@unset-sh/lexicons";
import {
  ACCOUNT_EMAIL_SCOPE,
  allowsFence,
  allowsKeyCopy,
  grantCovers,
  GRAPH_DECLARATION_SCOPE,
  PICTURE_SCOPES,
  PLUGIN_SPACES_SCOPE,
  REPORT_SCOPE,
  GROUP_FOUNDING_SCOPES,
  GROUP_MEMBER_SCOPES,
  SCOPE,
  SPACES_SCOPE,
  STYLE_SCOPE,
} from "./scopes.ts";

describe("scopes", () => {
  test("scopes_parse_all", () => {
    // An authorization server drops a token it cannot parse without an error (@atproto/oauth-provider
    // request-manager.ts), so a token the pinned parser refuses would silently never be granted.
    expect(SCOPE.split(" ").filter((token) => !isAtprotoOauthScope(token))).toEqual([]);
    expect(SCOPE).not.toMatch(/transition:/);
  });

  test("space_grants_have_explicit_collections_and_no_network_permission_set", () => {
    expect(SCOPE).not.toContain("include:");
    const grants = SPACES_SCOPE.split(" ").map((scope) => SpacePermission.fromString(scope));
    expect(grants).toHaveLength(9);
    expect(grants.filter((grant) => grant?.authority === "*")).toHaveLength(4);
    for (const grant of grants) {
      expect(grant).not.toBeNull();
      expect(grant?.hasCollections).toBe(true);
      expect(grant?.spaceType).not.toBe("*");
      expect(grant?.collection).not.toContain("*");
    }
  });

  test("space_grants_preserve_own_private_and_shared_read_boundaries", () => {
    const self = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const other = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const permissions = new ScopePermissions(
      SPACES_SCOPE.split(" ").map((scope) => {
        const grant = SpacePermission.fromString(scope);
        if (!grant) throw new Error("Invalid space scope");
        return grant.withResolvedAuthority(self).toString();
      }),
    );
    for (const authority of [self, other] as const) {
      const target = { authority, spaceType: "sh.unset.space.private", skey: "self" } as const;
      expect(permissions.allowsSpace(target, { action: "read" })).toBe(authority === self);
      for (const action of ["create", "update", "delete"] as const) {
        expect(permissions.allowsSpace(target, { action, collection: "sh.unset.chat.keyBackup" })).toBe(
          authority === self,
        );
        expect(permissions.allowsSpace(target, { action, collection: "app.bsky.feed.post" })).toBe(false);
      }
      expect(permissions.allowsSpace(target, { manage: "create" })).toBe(authority === self);
      expect(permissions.allowsSpace(target, { manage: "update" })).toBe(false);
      expect(permissions.allowsSpace(target, { manage: "delete" })).toBe(false);
    }
    for (const spaceType of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
      for (const authority of [self, other] as const) {
        const target = { authority, spaceType, skey: "self" };
        expect(permissions.allowsSpace(target, { action: "read" })).toBe(true);
        for (const action of ["create", "update", "delete"] as const) {
          for (const collection of ["sh.unset.card", "sh.unset.actor.page", "sh.unset.embed.image"] as const) {
            expect(permissions.allowsSpace(target, { action, collection })).toBe(authority === self);
          }
          expect(permissions.allowsSpace(target, { action, collection: "sh.unset.chat.keyBackup" })).toBe(false);
        }
        expect(permissions.allowsSpace(target, { manage: "create" })).toBe(authority === self);
        expect(permissions.allowsSpace(target, { manage: "update" })).toBe(authority === self);
        expect(permissions.allowsSpace(target, { manage: "delete" })).toBe(false);
      }
    }
    for (const authority of [self, other] as const) {
      const target = { authority, spaceType: "sh.unset.space.inbox", skey: "self" } as const;
      expect(permissions.allowsSpace(target, { action: "read" })).toBe(authority === self);
      for (const action of ["create", "update", "delete"] as const) {
        for (const collection of [
          "sh.unset.graph.followRequest",
          "sh.unset.graph.friendRequest",
          "sh.unset.graph.notice",
        ] as const) {
          // The existing authority=* write grant also applies to the member's own inbox.
          expect(permissions.allowsSpace(target, { action, collection })).toBe(true);
        }
        expect(permissions.allowsSpace(target, { action, collection: "sh.unset.card" })).toBe(false);
      }
      expect(permissions.allowsSpace(target, { manage: "create" })).toBe(authority === self);
      expect(permissions.allowsSpace(target, { manage: "update" })).toBe(authority === self);
      expect(permissions.allowsSpace(target, { manage: "delete" })).toBe(false);
    }
    expect(
      permissions.allowsSpace(
        { authority: self, spaceType: "sh.unset.space.unknown", skey: "self" },
        { action: "read" },
      ),
    ).toBe(false);
    expect(
      new ScopePermissions("atproto").allowsSpace(
        { authority: self, spaceType: "sh.unset.space.private", skey: "self" },
        { action: "read" },
      ),
    ).toBe(false);
    expect(
      grantCovers(
        SCOPE.split(" ")
          .filter((scope) => !scope.startsWith("space:"))
          .join(" "),
      ),
    ).toEqual({ ok: true });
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
      missing: expect.arrayContaining([
        "repo:sh.unset.actor.page?action=update",
        "repo:sh.unset.card?action=create",
      ]) as string[],
    });
  });

  test("only_the_collections_written_today_webp_and_key_copy_uploads_the_spaces_set_and_the_email_are_asked_for", () => {
    expect(SCOPE).toBe(
      "atproto repo:sh.unset.actor.profile repo:sh.unset.actor.page repo:sh.unset.card " +
        "blob:image/webp repo:sh.unset.embed.image repo:sh.unset.actor.style blob:application/json " +
        `${GRAPH_DECLARATION_SCOPE} ` +
        `repo:sh.unset.graph.follow repo:sh.unset.graph.friend ${SPACES_SCOPE} ` +
        `${PLUGIN_SPACES_SCOPE} ${ACCOUNT_EMAIL_SCOPE} ` +
        `${REPORT_SCOPE} ${GROUP_FOUNDING_SCOPES.join(" ")} ${GROUP_MEMBER_SCOPES.join(" ")}`,
    );
    expect(new ScopePermissions(SCOPE.split(" ")).allowsBlob({ mime: "application/json" })).toBe(true);
  });

  test("the_profile_permission_set_names_only_collections_the_client_asks_to_write", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    const collections = sh.unset.authProfile.main.permissions.flatMap((permission) =>
      Array.isArray(permission.options.collection) ? permission.options.collection.map(String) : [],
    );
    expect(collections.filter((collection) => !permissions.allowsRepo({ collection, action: "create" }))).toEqual([]);
  });

  test("allowsFence_only_with_the_fence_in_every_space_a_page_is_kept_in", () => {
    const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    expect(allowsFence(SCOPE, did)).toBe(true);
    // As a PDS writes the grant out.
    const written = SCOPE.replaceAll(/(space:[^ ?]+\?)(?!authority=)/g, `$1authority=${did}&`);
    expect(written).not.toBe(SCOPE);
    expect(allowsFence(written, did)).toBe(true);
    expect(allowsFence(written, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb")).toBe(false);
    expect(allowsFence(SCOPE.replaceAll("&collection=sh.unset.fence", ""), did)).toBe(false);
    const inThree = SCOPE.split(" ").map((token) =>
      token.startsWith("space:sh.unset.space.chosen?") && !token.includes("authority=")
        ? token.replace("&collection=sh.unset.fence", "")
        : token,
    );
    expect(allowsFence(inThree.join(" "), did)).toBe(false);
    expect(allowsFence("atproto", did)).toBe(false);
  });

  test("allowsKeyCopy_only_with_a_json_blob_scope", () => {
    expect(allowsKeyCopy(SCOPE)).toBe(true);
    expect(allowsKeyCopy(`atproto ${SPACES_SCOPE} blob:image/webp`)).toBe(false);
    expect(allowsKeyCopy("")).toBe(false);
  });

  test("the declaration and public list copies are asked for and do not invalidate older sessions", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsRepo({ collection: "sh.unset.graph.declaration", action: "create" })).toBe(true);
    expect(permissions.allowsRepo({ collection: "sh.unset.graph.friend", action: "create" })).toBe(true);
    expect(permissions.allowsRepo({ collection: "sh.unset.graph.block", action: "create" })).toBe(false);
    const older = SCOPE.replace(GRAPH_DECLARATION_SCOPE, "")
      .replace("repo:sh.unset.graph.follow", "")
      .replace("repo:sh.unset.graph.friend", "");
    expect(grantCovers(older)).toEqual({ ok: true });
  });

  test("the_report_scope_allows_createReport_to_any_service_and_no_other_call", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    const aud = "did:plc:4ngex5buz33z3wmgznkempms#atproto_labeler";
    expect(permissions.allowsRpc({ aud, lxm: "com.atproto.moderation.createReport" })).toBe(true);
    expect(permissions.allowsRpc({ aud, lxm: "tools.ozone.moderation.emitEvent" })).toBe(false);
  });

  test("the_founding_scopes_allow_service_auth_to_a_group_host_for_redeeming_and_provisioning_only", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    const aud = "did:web:groups.staging.unset.ac#atgrp";
    expect(permissions.allowsRpc({ aud, lxm: "org.atgrp.internal.redeemAdmission" })).toBe(true);
    expect(permissions.allowsRpc({ aud, lxm: "org.atgrp.internal.provisionGroup" })).toBe(true);
    expect(permissions.allowsRpc({ aud, lxm: "org.atgrp.internal.deleteGroup" })).toBe(false);
    expect(grantCovers(SCOPE.replace(` ${GROUP_FOUNDING_SCOPES.join(" ")}`, ""))).toEqual({ ok: true });
  });

  test("the_member_scopes_allow_joining_leaving_reading_and_answering_requests_but_not_running_groups", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    const aud = "did:web:groups.staging.unset.ac";
    for (const lxm of [
      "org.atgrp.requestJoin",
      "org.atgrp.leaveGroup",
      "org.atgrp.internal.listMembers",
      "org.atgrp.internal.listSpaceRecords",
      "org.atgrp.internal.getGroupAuth",
      "org.atgrp.denyJoinRequest",
    ])
      expect(permissions.allowsRpc({ aud, lxm })).toBe(true);
    expect(permissions.allowsRpc({ aud, lxm: "org.atgrp.internal.deactivateGroup" })).toBe(false);
    expect(grantCovers(SCOPE.replace(` ${GROUP_MEMBER_SCOPES.join(" ")}`, ""))).toEqual({ ok: true });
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

  test("the_blob_scopes_allow_webp_uploads_and_no_other_picture", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsBlob({ mime: "image/png" })).toBe(false);
    expect(permissions.allowsBlob({ mime: "image/webp" })).toBe(true);
    expect(permissions.allowsBlob({ mime: "image/jpeg" })).toBe(false);
    expect(permissions.allowsRepo({ collection: "sh.unset.embed.image", action: "create" })).toBe(true);
  });

  test("grantCovers_a_grant_from_before_the_picture_scopes_and_one_with_the_png_scope_no_longer_asked_for", () => {
    // Pictures are optional: a session granted before they were asked for still starts. So does one whose grant is wider.
    const before = SCOPE.split(" ")
      .filter((token) => !(PICTURE_SCOPES as readonly string[]).includes(token))
      .join(" ");
    expect(new ScopePermissions(before.split(" ")).allowsBlob({ mime: "image/webp" })).toBe(false);
    expect(grantCovers(before)).toEqual({ ok: true });
    expect(grantCovers(`${SCOPE} blob:image/png`)).toEqual({ ok: true });
  });

  test("the_style_scope_writes_the_style_record_and_a_grant_from_before_it_still_starts", () => {
    expect(
      new ScopePermissions(SCOPE.split(" ")).allowsRepo({ collection: "sh.unset.actor.style", action: "update" }),
    ).toBe(true);
    const before = SCOPE.split(" ")
      .filter((token) => token !== STYLE_SCOPE)
      .join(" ");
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
