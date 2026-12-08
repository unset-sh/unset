// What the community routes call: founding one on the group host for the caller. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";

export type NewCommunity = {
  /** The handle's first label; the host's handle domain follows it. */
  readonly name: string;
  readonly displayName: string;
  readonly description?: string;
};

export type FoundFailure =
  | "handle_taken"
  | "not_allowed"
  | "scope_missing"
  | "session_ended"
  | "host_unreachable"
  | "invalid"
  /** The host answered in a way unset could not use. */
  | "failed"
  /** The group exists with the member as its founder, but unset's grant on it could not be kept. */
  | "incomplete";

export type FoundOutcome =
  | { readonly ok: true; readonly did: Did; readonly handle: string }
  | { readonly ok: false; readonly failure: FoundFailure };

/** A community as anyone sees it. Without `about`, its group lets only members read who it is. */
export type CommunityView = {
  readonly did: Did;
  readonly handle: string;
  readonly about?: { readonly displayName: string; readonly description?: string };
};

export type CommunityRead =
  | { readonly ok: true; readonly community: CommunityView }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" };

/** A community by its handle or DID; undefined when unset has no group host or no service identity. */
export type CommunityDirectoryPort = ((actor: string) => Promise<CommunityRead>) | undefined;

/** Undefined when unset has no group host or no service identity. */
export type FoundingPort = ((member: Did, community: NewCommunity) => Promise<FoundOutcome>) | undefined;
