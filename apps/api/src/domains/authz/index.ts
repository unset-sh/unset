// Who may do what: the port every operation asks before it acts. The application names
// the principal, the action and the resource; the decision is made outside this process by OpenFGA, on the model in
// packages/authz and the relationships backend recorded from its own data. Nothing here knows which engine decides.
// packages/authz/src/index.ts spells the same resources and decisions for the engine's side; a domain imports no
// package, so src/adapters/openfga/index.ts `PortsAgree` fails the type check whenever the two differ.
import type { Did } from "../identity/index.ts";

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: Did } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it (packages/authz). */
export type Resources = {
  readonly profile: { readonly actions: "read" | "read_signed_in" | "update" };
  /**
   * A member's unset.sh account; its id is the owner's DID. `manage_security`: their passkeys and signed-in browsers.
   * `read_notifications` and `manage_notifications`: their inbox. The inbox is not the devices list. `delete`: erasing
   * the account (domains/account/erasure.ts).
   */
  readonly account: {
    readonly actions: "manage_security" | "read_notifications" | "manage_notifications" | "delete";
  };
  /** A member's installation of a plugin, id `<member DID>/<plugin name>`; each action is a Core operation it may call. */
  readonly installation: { readonly actions: PluginOperation };
  /** A community, id = its DID. A copy of its member list and role records, which stay the truth and are checked too. */
  readonly community: { readonly actions: "read" | "admit" | "edit_pages" | "assign_roles" };
};

/** The Core operations a member can grant a plugin (domains/plugins names their versions). */
export type PluginOperation = "profile_read" | "notifications_read";
export type ResourceKind = keyof Resources;
export type Resource<K extends ResourceKind = ResourceKind> = {
  readonly kind: K;
  /** The resource's own id; for a profile, its owner's DID. */
  readonly id: string;
};

/** `unavailable`: no decision could be had in time. It is never an allow; the caller refuses with 503. */
export type Decision = "allow" | "deny" | "unavailable";

export type Authorizer = {
  may<K extends ResourceKind>(
    principal: Principal,
    action: Resources[K]["actions"],
    resource: Resource<K>,
  ): Promise<Decision>;
  /** True when a decision can be had now. Never throws. */
  ready(): Promise<boolean>;
};

/** Who sees a member's profile, as their main page chooses it (sh.unset.actor.page `visibility`). */
export type ProfileVisibility = "public" | "signed-in" | "owner-only";

/**
 * What backend tells the engine as its own data changes; the engine decides only from what was recorded. A member owns
 * their profile and their account from the sign-in that finds or creates them. Recording again is harmless. Throws when it could not
 * record, so the caller refuses rather than leave a member who cannot reach their own profile.
 */
export type AuthzFacts = {
  recordProfileOwner(did: Did): Promise<void>;
  recordAccountOwner(did: Did): Promise<void>;
  /** Who sees the profile from now on; replaces the level recorded before, in one write. */
  recordProfileVisibility(did: Did, visibility: ProfileVisibility): Promise<void>;
  /**
   * Retracts everything recorded about the member: that they own their profile and account, and who sees the profile.
   * For an account being erased. Retracting what is already gone is harmless, so a failed erasure can be run again.
   */
  forgetMember(did: Did): Promise<void>;
};

/** The principal for a session, or the anonymous one without. */
export const principalOf = (session: { readonly did: Did } | null): Principal =>
  session === null ? { kind: "anonymous" } : { kind: "member", did: session.did };

/** A member's own profile, the one resource the `/me/profile` routes act on. */
export const ownProfile = (did: Did): Resource<"profile"> => ({ kind: "profile", id: did });
