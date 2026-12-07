// Who may do what: the port every operation asks before it acts. Nothing here knows which engine decides;
// src/openfga/ is the one implementation.

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: string } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it. */
export type Resources = {
  readonly profile: { readonly actions: "read" | "read_signed_in" | "update" };
  readonly account: {
    readonly actions: "manage_security" | "read_notifications" | "manage_notifications" | "delete";
  };
  /** A member's installation of a plugin, id `<member DID>/<plugin name>`; each action is a Core operation it may call. */
  readonly installation: { readonly actions: PluginOperation };
  /** A community, id = its DID. A copy of its member list and role records, which stay the truth and are checked too. */
  readonly community: { readonly actions: "read" | "admit" | "edit_pages" | "assign_roles" };
};

/** The Core operations a member can grant a plugin. */
export const PLUGIN_OPERATIONS = ["profile_read"] as const;
export type PluginOperation = (typeof PLUGIN_OPERATIONS)[number];
export type ResourceKind = keyof Resources;
export type Resource<K extends ResourceKind = ResourceKind> = { readonly kind: K; readonly id: string };

/** `unavailable`: no decision could be had in time. It is never an allow; the caller refuses with 503. */
export type Decision = "allow" | "deny" | "unavailable";

export type Authorizer = {
  may<K extends ResourceKind>(
    principal: Principal,
    action: Resources[K]["actions"],
    resource: Resource<K>,
  ): Promise<Decision>;
};

/**
 * Who a member lets see their profile: sh.unset.actor.page `visibility` on their main page, as a reader takes it.
 * Advisory for now: the profile read does not enforce it, so these tuples are not reconciled
 * with the PDS records until AT Protocol private spaces arrive.
 */
export type Visibility = "public" | "signed-in" | "owner-only";

/**
 * The facts the server and the worker write when something happens; the engine's relationships are derived from
 * these. `profile-owner`: the member owns their profile. `account-owner`: the member owns their unset.sh account. `profile-visibility`: the one level of who sees it now;
 * `plugin-installation`: whether the member's installation of a plugin is enabled and the operations it holds, replacing
 * what was recorded before; `community-role`: the member's one role in a community;
 * recording a level replaces any other, and retracting it leaves the profile seen by its owner only.
 */
export type Fact =
  | { readonly kind: "profile-owner"; readonly did: string }
  | { readonly kind: "account-owner"; readonly did: string }
  | { readonly kind: "profile-visibility"; readonly did: string; readonly visibility: Visibility }
  | {
      readonly kind: "plugin-installation";
      readonly did: string;
      readonly plugin: string;
      readonly enabled: boolean;
      readonly operations: readonly PluginOperation[];
    }
  | { readonly kind: "community-role"; readonly community: string; readonly did: string; readonly role: CommunityRole };

/** A member's place in a community: one of these, or none once retracted. */
export type CommunityRole = "owner" | "admin" | "moderator" | "member";

export type FactWriter = { record(fact: Fact): Promise<void>; retract(fact: Fact): Promise<void> };
