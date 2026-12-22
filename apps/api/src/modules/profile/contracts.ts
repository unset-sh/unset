// What the profile routes call: the profile operations (src/domains/profile/operations.ts `createProfiles`), for the
// caller's own DID only. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { Visibility } from "../../domains/page/visibility.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { PublicCard } from "../../domains/page/public-page.ts";
import type { MemberStyle } from "../../domains/profile/style.ts";

export type ProfileView = {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly avatar?: string;
};
export type ProfileField = "displayName" | "description";
export type ProfileEdit = { readonly [F in ProfileField]?: string } & { readonly avatar?: string | null };
type ProfileReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
type ProfileWriteFailure = ProfileReadFailure | "conflict";
type EditRefusal =
  | {
      readonly reason: "field_refused";
      readonly field: ProfileField;
      readonly code: "text_invalid" | "text_too_long" | "name_reserved";
    }
  | {
      readonly reason: "avatar_refused";
      readonly code: "image_draft_missing" | "image_too_large" | "drafts_unavailable";
    }
  | { readonly reason: ProfileWriteFailure };

export type ProfilesPort = {
  get(did: Did): Promise<{ ok: true; profile: ProfileView } | { ok: false; reason: ProfileReadFailure }>;
  edit(did: Did, edit: ProfileEdit): Promise<{ ok: true; profile: ProfileView } | ({ ok: false } & EditRefusal)>;
};

/** A profile anyone can read. `handle` is the resolver's string, including `handle.invalid`. */
export type PublicProfileView = ProfileView & { readonly handle: string };
export type PublicProfilesPort = {
  read(actor: string): Promise<
    | {
        ok: true;
        profile: PublicProfileView;
        cards: readonly PublicCard[];
        /** Who the member lets see their page: its cards and the private cards they marked. */
        visibility: Visibility;
        /** The member has saved no page yet. */
        noPage?: true;
        /** The page names no level: only the cards here are for anyone but its owner. */
        noLevel?: true;
        /** The member's look, whoever reads the page. */
        style: MemberStyle;
      }
    | { ok: false; reason: "not_found" | "unavailable" | "failed" }
    /** The account resolves but holds neither an unset profile nor a page. */
    | { ok: false; reason: "no_records"; did: Did; handle: string; style: MemberStyle }
  >;
};

/** A page for followers, friends or the people chosen, read as `viewer` from the owner's audience space. */
export type AudiencePagesPort = {
  read(
    viewer: Did,
    owner: Did,
    audience: "followers" | "friends" | "chosen",
  ): Promise<
    | { readonly ok: true; readonly cards: readonly PublicCard[] }
    | { readonly ok: false; readonly reason: "forbidden" | "unavailable" }
  >;
};

/**
 * `has`: whether an account is an unset member (it signed in, or holds a chat account), for one with no records yet.
 * `known`: whether unset.sh knows the account, as a member or through its records in the AppView index, and it has not
 * deleted its unset.sh account; the image routes fetch nothing for any other DID. Both throw when the database cannot answer.
 */
export type MembersPort = { has(did: Did): Promise<boolean>; known(did: Did): Promise<boolean> };

/** The member's private cards `keep` lets through, read with their own grant; ok: false when it cannot be read. */
export type PrivatePagesPort = {
  read(
    did: Did,
    keep: (ref: { readonly visibility?: string }) => boolean,
  ): Promise<{ readonly ok: true; readonly cards: readonly PublicCard[] } | { readonly ok: false }>;
};

/** The owner's main page as its public records give it: its level, and the cards in the repo. */
export type OwnerPage = {
  readonly visibility: Visibility;
  readonly cards: readonly PublicCard[];
  /** There is no page record: never saved, or deleted. */
  readonly noPage?: true;
  /** The record names no level: only the cards in the repo are for anyone but the owner. */
  readonly noLevel?: true;
};

export type SeenCards =
  | { readonly ok: true; readonly cards: readonly PublicCard[]; readonly restricted?: true }
  | { readonly ok: false; readonly reason: "pds_unreachable" | "authorization_unavailable" };

/** Which of a member's cards one viewer sees (./visible-cards.ts). */
export type VisibleCardsPort = {
  seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards>;
};
