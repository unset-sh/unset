// What the client asks for.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope, ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { sh } from "@unset-sh/lexicons";
import {
  ACCOUNT_EMAIL_SCOPE,
  allowsFence,
  allowsKeyCopy,
  COMING_SPACE_SCOPES,
  UNDECIDED_SCOPES,
  DECLARATION_SCOPE,
  PRIVATE_SPACE,
  PLUGIN_SPACES_SCOPE,
  REPORT_SCOPE,
  GROUP_FOUNDING_SCOPES,
  maySignInDelete,
  GROUP_MEMBER_SCOPES,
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
  });

  test("the_shared_bookmark_and_the_settings_record_may_be_written_in_the_private_space_and_nowhere_else", () => {
    const self = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const permissions = new ScopePermissions(SCOPE.split(" "));
    for (const collection of ["community.lexicon.bookmarks.bookmark", "sh.unset.preferences"] as const) {
      expect(permissions.allowsRepo({ collection, action: "create" })).toBe(false);
      for (const scope of SPACES_SCOPE.split(" ")) {
        const grant = SpacePermission.fromString(scope)?.withResolvedAuthority(self);
        if (!grant) throw new Error("Invalid space scope");
        const target = { authority: self, spaceType: grant.spaceType, skey: "self" } as const;
        expect(new ScopePermissions(grant.toString()).allowsSpace(target, { action: "create", collection })).toBe(
          grant.spaceType === PRIVATE_SPACE,
        );
      }
    }
  });

  describe("what is asked for before anything uses it", () => {
    const self = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const other = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    type Nsid = `${string}.${string}.${string}`;
    /** The actions these grants allow on `collection`, in a space of the member's own and of someone else's. */
    const allowed = (spaceType: Nsid, collection: Nsid, skey = "self") => {
      const permissions = new ScopePermissions(
        [...COMING_SPACE_SCOPES, PLUGIN_SPACES_SCOPE].map((scope) => {
          const grant = SpacePermission.fromString(scope);
          if (!grant) throw new Error("Invalid space scope");
          return grant.withResolvedAuthority(self).toString();
        }),
      );
      const may = (authority: typeof self | typeof other) => [
        ...(permissions.allowsSpace({ authority, spaceType, skey }, { action: "read" }) ? ["read"] : []),
        ...(["create", "update", "delete"] as const).filter((action) =>
          permissions.allowsSpace({ authority, spaceType, skey }, { action, collection }),
        ),
      ];
      return { own: may(self), others: may(other) };
    };

    test("friend requests and their answers: left in others' inboxes, read in one's own", () => {
      const inbox = "sh.unset.space.inbox";
      // The grant for others' inboxes names no owner, so it counts for the member's own too.
      expect(allowed(inbox, "sh.unset.friendship.request")).toEqual({
        own: ["read", "create", "delete"],
        others: ["create", "delete"],
      });
      expect(allowed(inbox, "sh.unset.friendship.response")).toEqual({
        own: ["read", "create", "update", "delete"],
        others: ["create", "update", "delete"],
      });
      expect(allowed(inbox, "sh.unset.card").others).toEqual([]);
    });

    test("a plugin's values: in the member's own space for that plugin, whatever its key", () => {
      const key = "notes:did:plc:cccccccccccccccccccccccc";
      for (const collection of ["sh.unset.plugin.value", "sh.unset.fence"] as const)
        expect(allowed("sh.unset.space.plugin", collection, key)).toEqual({
          own: ["read", "create", "update", "delete"],
          others: [],
        });
      expect(allowed("sh.unset.space.plugin", "sh.unset.card", key).own).toEqual(["read"]);
    });

    test("what is not decided yet can be granted, and is not asked for", () => {
      expect(UNDECIDED_SCOPES.filter((token) => !isAtprotoOauthScope(token))).toEqual([]);
      const asked = SCOPE.split(" ");
      expect(UNDECIDED_SCOPES.filter((token) => asked.includes(token))).toEqual([]);
      const permissions = new ScopePermissions(asked);
      expect(permissions.allowsRpc({ aud: "did:web:host.example", lxm: "org.atgrp.listJoinRequests" })).toBe(false);
      const list = { authority: other, spaceType: "org.atgrp.members", skey: "self" } as const;
      expect(permissions.allowsSpace(list, { action: "create", collection: "org.atgrp.confirmation" })).toBe(false);
      const inbox = { authority: other, spaceType: "sh.unset.space.inbox", skey: "self" } as const;
      expect(permissions.allowsSpace(inbox, { action: "read_self" })).toBe(false);
    });
  });

  test("only_the_collections_written_today_webp_and_key_copy_uploads_the_spaces_set_and_the_email_are_asked_for", () => {
    expect(SCOPE).toBe(
      "atproto repo:sh.unset.actor.profile repo:sh.unset.actor.page repo:sh.unset.card " +
        "blob:image/webp repo:sh.unset.embed.image repo:sh.unset.actor.style?action=delete blob:application/json " +
        `${DECLARATION_SCOPE} ` +
        `repo:sh.unset.graph.follow repo:sh.unset.graph.friend ${SPACES_SCOPE} ${COMING_SPACE_SCOPES.join(" ")} ` +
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

  test("the declaration and public list copies are asked for", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsRepo({ collection: "sh.unset.declaration", action: "create" })).toBe(true);
    expect(permissions.allowsRepo({ collection: "sh.unset.graph.friend", action: "create" })).toBe(true);
    for (const collection of ["sh.unset.graph.block", "sh.unset.graph.declaration"])
      expect(permissions.allowsRepo({ collection, action: "create" })).toBe(false);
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
  });

  test("the_email_scope_reads_the_email_and_changes_nothing", () => {
    // getSession leaves emailConfirmed out unless the grant allows this (PDS getSession.ts `output()`).
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsAccount({ attr: "email", action: "read" })).toBe(true);
    expect(permissions.allowsAccount({ attr: "email", action: "manage" })).toBe(false);
    expect(permissions.allowsAccount({ attr: "repo", action: "read" })).toBe(false);
  });

  test("the_blob_scopes_allow_webp_uploads_and_no_other_picture", () => {
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(permissions.allowsBlob({ mime: "image/png" })).toBe(false);
    expect(permissions.allowsBlob({ mime: "image/webp" })).toBe(true);
    expect(permissions.allowsBlob({ mime: "image/jpeg" })).toBe(false);
    expect(permissions.allowsRepo({ collection: "sh.unset.embed.image", action: "create" })).toBe(true);
  });

  test("the_earlier_look_of_a_member_can_be_deleted_and_no_longer_written", () => {
    const collection = "sh.unset.actor.style";
    const permissions = new ScopePermissions(SCOPE.split(" "));
    expect(maySignInDelete(collection, undefined, SCOPE)).toBe(true);
    for (const action of ["create", "update"] as const)
      expect(permissions.allowsRepo({ collection, action })).toBe(false);
  });
});
