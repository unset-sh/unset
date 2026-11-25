// P2.04 (scopes.ts): what the client asks for and what a sign-in must have been granted.
import { describe, expect, test } from "bun:test";
import { isAtprotoOauthScope } from "@atproto/oauth-scopes";
import { grantCovers, SCOPE } from "./scopes.ts";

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
        ...["create", "update", "delete"].map((action) => `repo:sh.unset.actor.card?action=${action}`),
      ],
    });
  });

  test("grantCovers_a_grant_from_before_the_page_and_cards_as_missing_them", () => {
    // A member who signed in when only the profile was asked for consents again for the page and the cards.
    expect(grantCovers("atproto repo:sh.unset.actor.profile")).toMatchObject({
      ok: false,
      missing: expect.arrayContaining([
        "repo:sh.unset.actor.page?action=update",
        "repo:sh.unset.actor.card?action=create",
      ]),
    });
  });

  test("grantCovers_another_collection_grants_nothing", () => {
    expect(grantCovers("atproto repo:sh.unset.card")).toMatchObject({ ok: false });
    expect(grantCovers("")).toMatchObject({ ok: false });
  });
});
