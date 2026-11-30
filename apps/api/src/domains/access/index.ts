// Who may do what (agent-kit org-0018, org-0022): the port every operation asks before it acts. The application names
// the principal, the action and the resource; the decision is made outside this process by OpenFGA, on the model in
// packages/access and the relationships backend recorded from its own data. Nothing here knows which engine decides.
// packages/access/src/index.ts spells the same resources and decisions for the engine's side; a domain imports no
// package, so src/adapters/openfga/index.ts `PortsAgree` fails the type check whenever the two differ.
import type { Did } from "../identity/index.ts";

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: Did } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it (packages/access). */
export type Resources = {
  readonly profile: { readonly actions: "read" | "update" };
  /**
   * A member's unset.sh account; its id is the owner's DID. `manage_security`: their passkeys and signed-in browsers.
   * `read_notifications` and `manage_notifications`: their inbox. The inbox is not the devices list.
   */
  readonly account: { readonly actions: "manage_security" | "read_notifications" | "manage_notifications" };
};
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
export type AccessFacts = {
  recordProfileOwner(did: Did): Promise<void>;
  recordAccountOwner(did: Did): Promise<void>;
  /** Who sees the profile from now on; replaces the level recorded before, in one write. */
  recordProfileVisibility(did: Did, visibility: ProfileVisibility): Promise<void>;
};

/** The principal for a session, or the anonymous one without. */
export const principalOf = (session: { readonly did: Did } | null): Principal =>
  session === null ? { kind: "anonymous" } : { kind: "member", did: session.did };

/** A member's own profile, the one resource the `/me/profile` routes act on. */
export const ownProfile = (did: Did): Resource<"profile"> => ({ kind: "profile", id: did });

/** A member's own account, the one resource the `/me/passkeys` routes act on. */
export const ownAccount = (did: Did): Resource<"account"> => ({ kind: "account", id: did });

/**
 * The caller's session, once the authorizer lets them do `action` on their own account; else why not. The one place
 * the fail-closed order lives for the `/me` account routes: no session first, then `unavailable`, then `deny`.
 */
export async function ownAccountSession<S extends { readonly did: Did }>(
  sessions: { current(headers: Headers): Promise<S | null> },
  authorizer: Authorizer,
  headers: Headers,
  action: Resources["account"]["actions"],
): Promise<S | "no_session" | "authorization_unavailable" | "forbidden"> {
  const session = await sessions.current(headers);
  if (session === null) return "no_session";
  const decision = await authorizer.may(principalOf(session), action, ownAccount(session.did));
  if (decision === "unavailable") return "authorization_unavailable";
  if (decision === "deny") return "forbidden";
  return session;
}
