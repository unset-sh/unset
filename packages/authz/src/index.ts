// Who may do what: the port every operation asks before it acts. Nothing here knows which engine decides;
// src/openfga/ is the one implementation.
import { type Grant, GRANTS } from "@unset-sh/plugin-contract";

/** Who is asking: a signed-in member by DID, or a caller with no session. Never a claim taken from the request. */
export type Principal = { readonly kind: "member"; readonly did: string } | { readonly kind: "anonymous" };

/** Each kind of resource and its actions. A new kind comes with the model and tests that use it. */
export type Resources = {
  readonly profile: { readonly actions: "read" | "read_signed_in" | "update" };
  readonly account: {
    readonly actions: "manage_security" | "read_notifications" | "manage_notifications" | "delete" | "export";
  };
  /** A member's installation of a plugin, id `<member DID>/<plugin name>`; each action is a Core operation it may call. */
  readonly installation: { readonly actions: PluginOperation };
};

/** The Core operations a member can grant a plugin, one for each lexicon in packages/lexicons/lexicons/sh/unset/plugin. */
export const PLUGIN_OPERATIONS = GRANTS;
export type PluginOperation = Grant;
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
 * The API's profile reads hold a page to the stricter of the record and these tuples, and the graph worker's page
 * sync brings the tuples in line with each record whose visibility the index saw change.
 */
export type Visibility = "public" | "signed-in" | "owner-only";

/**
 * The facts the server and the worker write when something happens; the engine's relationships are derived from
 * these. `profile-owner` and `account-owner`: the member owns their profile or unset.sh account. `profile-visibility`:
 * the one level of who sees it now; recording a level replaces any other, and retracting it leaves the profile seen by
 * its owner only. `plugin-installation`: whether the member's installation of a plugin is enabled and the operations
 * it holds, replacing what was recorded before.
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
    };

export type FactWriter = { record(fact: Fact): Promise<void>; retract(fact: Fact): Promise<void> };
