// Who may do what: the port every operation asks before it acts. Copied from unset-sh/backend
// src/domains/access/index.ts (main, 2026-11-24) with the engine-specific comment removed. Nothing here knows
// which engine decides; src/openfga/ is the one implementation.

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: string } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it. */
export type Resources = {
  readonly profile: { readonly actions: "read" | "update" };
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

/** The facts the worker writes when something happens; the engine's relationships are derived from these. */
export type Fact = { readonly kind: "profile-created"; readonly did: string; readonly isPublic: boolean };

export type FactWriter = { record(fact: Fact): Promise<void>; retract(fact: Fact): Promise<void> };
