// Who may do what: the port every operation asks before it acts. Postgres decides (libs/postgres/authorizer.ts).
import type { Grant } from "@unset-sh/plugin-contract";
import type { Did } from "../identity/index.ts";

/** Who is asking: a signed-in member by DID, or a caller with no session. */
export type Principal = { readonly kind: "member"; readonly did: Did } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with its rule there and its cases in test-permission-cases.ts. */
export type Resources = {
  readonly profile: { readonly actions: "read" | "read_signed_in" | "update" };
  /**
   * A member's unset.sh account (id: owner's DID). `manage_security`: passkeys and browsers. `read_notifications`,
   * `manage_notifications`: the inbox. `delete`: erasing the account.
   */
  readonly account: {
    readonly actions: "manage_security" | "read_notifications" | "manage_notifications" | "delete" | "export";
  };
  /**
   * A member's installation of a plugin, id `<member DID>/<plugin name>`; each action is a Core operation it may call.
   */
  readonly installation: { readonly actions: PluginOperation };
};

/** The Core operations a member can grant a plugin (packages/plugin-contract generates them from the lexicons). */
export type PluginOperation = Grant;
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
};

/** Who sees a member's profile, as their main page chooses it (sh.unset.actor.page `visibility`). */
export type ProfileVisibility = "public" | "signed-in" | "owner-only";

/** A moment on the database's own clock. */
export type ReadAt = string & { readonly __brand: "ReadAt" };

/**
 * What the backend records for the decision as a page's level changes. Who owns a profile and an account, and what a
 * plugin may do, is decided from the rows that say so. Recording again is harmless; it throws when it could not record.
 */
export type AuthzFacts = {
  /** The moment to give with a level: asked before the page it comes from is read. */
  readingNow(): Promise<ReadAt>;
  /**
   * Who sees the profile from now on, as the member's page said at `readAt`; replaces the level recorded before, in one
   * write. Throws when it did not come to hold: something newer does, or it could not be told. Read the page again.
   */
  recordProfileVisibility(did: Did, visibility: ProfileVisibility, readAt: ReadAt): Promise<void>;
  /**
   * Holds the profile to `visibility` when that is for no more people than the recorded level, and answers whether it
   * was. For a page from an older state of the repo: it can take away and never opens. The level keeps its time.
   */
  narrowProfileVisibility(did: Did, visibility: ProfileVisibility): Promise<boolean>;
  /** Drops the level of a member who is erased; repeating is harmless. */
  forgetMember(did: Did): Promise<void>;
};

/**
 * Whether background work may be done for a member now. `gone`: their account was erased, or that has begun, and nothing
 * more is done for them. `signed_out`: only what needs no grant of theirs.
 */
export type EligibilityOf = (did: Did) => Promise<"gone" | "signed_out" | "signed_in">;

/** The principal for a session, or the anonymous one without. */
export const principalOf = (session: { readonly did: Did } | null): Principal =>
  session === null ? { kind: "anonymous" } : { kind: "member", did: session.did };

/** A member's own profile, the one resource the `/me/profile` routes act on. */
export const ownProfile = (did: Did): Resource<"profile"> => ({ kind: "profile", id: did });
