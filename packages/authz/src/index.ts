// Who may do what: the port every operation asks before it acts. Copied from unset-sh/backend
// src/domains/authz/index.ts (main, 2026-11-24) with the engine-specific comment removed. Nothing here knows
// which engine decides; src/openfga/ is the one implementation.

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: string } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it. */
export type Resources = {
  readonly profile: { readonly actions: "read" | "read_signed_in" | "update" };
  readonly account: {
    readonly actions: "manage_security" | "read_notifications" | "manage_notifications" | "delete";
  };
};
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
 * recording a level replaces any other, and retracting it leaves the profile seen by its owner only.
 */
export type Fact =
  | { readonly kind: "profile-owner"; readonly did: string }
  | { readonly kind: "account-owner"; readonly did: string }
  | { readonly kind: "profile-visibility"; readonly did: string; readonly visibility: Visibility };

export type FactWriter = { record(fact: Fact): Promise<void>; retract(fact: Fact): Promise<void> };
