// What the profile routes call: the profile operations (src/domains/profile/operations.ts `createProfiles`), for the
// caller's own DID only. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { Did } from "../../domains/identity/index.ts";
import type { PublicCard } from "../../domains/profile/public-page.ts";

export type ProfileView = {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
};
export type ProfileField = "displayName" | "description";
export type ProfileEdit = { readonly [F in ProfileField]?: string };
type ProfileReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
type ProfileWriteFailure = ProfileReadFailure | "conflict" | "record_invalid";
type EditRefusal =
  | { readonly reason: "field_refused"; readonly field: ProfileField; readonly code: "text_invalid" | "text_too_long" }
  | { readonly reason: ProfileWriteFailure };

export type ProfilesPort = {
  get(did: Did): Promise<{ ok: true; profile: ProfileView } | { ok: false; reason: ProfileReadFailure }>;
  edit(did: Did, edit: ProfileEdit): Promise<{ ok: true; profile: ProfileView } | ({ ok: false } & EditRefusal)>;
};

/** A profile anyone can read. `handle` is the resolver's string, including `handle.invalid`. */
export type PublicProfileView = ProfileView & { readonly handle: string };
/** One markdown card on the public page, and its cell on the page's grid; `cards` holds every kind. */
export type PublicDocumentView = {
  readonly text: string;
  readonly layout?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
};
export type PublicProfilesPort = {
  read(actor: string): Promise<
    | {
        ok: true;
        profile: PublicProfileView;
        documents: readonly PublicDocumentView[];
        cards: readonly PublicCard[];
      }
    | { ok: false; reason: "not_found" | "unavailable" | "failed" }
  >;
};
