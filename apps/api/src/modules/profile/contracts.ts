// What the profile routes call: the profile operations (src/modules/profile/operations.ts `createProfiles`), for the
// caller's own DID only. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { GonePictures } from "../../shared/documents/card-pictures.ts";
import type { Visibility } from "../../shared/documents/visibility.ts";
import type { Did, HandleNames } from "../../shared/identity/index.ts";
import type { CardRef, PublicCard } from "../../shared/documents/public-page.ts";
import type { MemberStyle } from "../../shared/documents/style.ts";

export type ProfileView = {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly avatar?: string;
};
/** The caller's own profile, with the version an edit of it names. */
export type OwnProfileView = ProfileView & { readonly cid: string };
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
  get(did: Did): Promise<{ ok: true; profile: OwnProfileView } | { ok: false; reason: ProfileReadFailure }>;
  /** `cid`: the version the edit was chosen over, as `get` answered it. */
  edit(
    did: Did,
    edit: ProfileEdit,
    cid: string,
  ): Promise<{ ok: true; profile: OwnProfileView } | ({ ok: false } & EditRefusal)>;
};

/**
 * A profile anyone can read. `handle` is the verified one, `handle.invalid` when it does not verify, and absent when it
 * could not be checked; `lastHandle` then says what it was, for words alone.
 */
export type PublicProfileView = ProfileView & HandleNames;
export type PublicProfilesPort = {
  /**
   * `viewer`: who is reading. An account its host does not serve is not_found to everyone but its own member, and
   * everyone but the member is held to their unfinished changes to fewer people (shared/documents/narrowing.ts).
   */
  read(
    actor: string,
    viewer?: Did,
  ): Promise<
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
        /** How many cards it lists that are not there or cannot be made out; for its owner only. */
        leftOut?: number;
        /** The most open level of each card an unfinished change still holds, by record key. */
        held?: ReadonlyMap<string, Visibility>;
        /** The records of the pictures the member deleted: in no card anyone else is shown. */
        gonePictures?: GonePictures;
        /** The changes to fewer people that this answer already accounts for, by version. */
        changes?: ReadonlySet<string>;
        /** The member's look, whoever reads the page. */
        style: MemberStyle;
        /** What the account's server said when this read asked whether it serves the account; absent when it did not. */
        hostSaid?: "active" | "nothing";
      }
    | { ok: false; reason: "not_found" | "unavailable" | "failed" }
    /** The account resolves but holds neither an unset profile nor a page. */
    | ({ ok: false; reason: "no_records"; did: Did; style: MemberStyle } & HandleNames)
  >;
  /** Whether the account's own server says that it serves it, asked now; `unknown` when it does not say. */
  servedByHost(did: Did): Promise<"yes" | "no" | "unknown">;
};

/** The cards `keep` lets through of a page for followers, friends or the people chosen, read as `viewer` from its space. */
export type AudiencePagesPort = {
  read(
    viewer: Did,
    owner: Did,
    audience: "followers" | "friends" | "chosen",
    keep: (ref: CardRef) => boolean,
    /** As OwnerPage's `gonePictures`. */
    gone?: GonePictures,
  ): Promise<
    | { readonly ok: true; readonly cards: readonly PublicCard[] }
    | { readonly ok: false; readonly reason: "forbidden" | "unavailable" }
  >;
};

/**
 * `has`: whether an account is an unset member (it signed in, or holds a chat account), for one with no records yet.
 * `standing`: `known` when unset.sh knows the account, as a member or through its records in the AppView index, and it
 * has not deleted its unset.sh account; `unrecorded` for such a one while nothing here says whether its host serves it;
 * `hidden` while its host does not serve it, which only the member may look
 * past; else `unknown`. Both throw when the database cannot answer.
 */
export type MembersPort = {
  has(did: Did): Promise<boolean>;
  standing(did: Did): Promise<"known" | "unrecorded" | "hidden" | "unknown">;
};

/**
 * The member's private cards `keep` lets through, read with their own grant; ok: false when one or the page cannot be
 * read. `listed`: every card the page names, also when one of them then cannot be read; null when the page itself cannot.
 */
export type PrivatePagesPort = {
  read(
    did: Did,
    keep: (ref: CardRef) => boolean,
    /** As OwnerPage's `gonePictures`. */
    gone?: GonePictures,
  ): Promise<
    | {
        readonly ok: true;
        readonly cards: readonly PublicCard[];
        readonly listed: readonly CardRef[];
        /** As OwnerPage's. */
        readonly leftOut?: number;
      }
    | { readonly ok: false; readonly listed: readonly CardRef[] | null }
  >;
};

/** The owner's main page as its public records give it: its level, and the cards in the repo. */
export type OwnerPage = {
  readonly visibility: Visibility;
  readonly cards: readonly PublicCard[];
  /** There is no page record: never saved, or deleted. */
  readonly noPage?: true;
  /** The record names no level: only the cards in the repo are for anyone but the owner. */
  readonly noLevel?: true;
  /** How many cards it lists that are not there or cannot be made out; for its owner only. */
  readonly leftOut?: number;
  /** The most open level of each card an unfinished change still holds. */
  readonly held?: ReadonlyMap<string, Visibility>;
  /** The records of the pictures the member deleted: in no card anyone else is shown. */
  readonly gonePictures?: GonePictures;
  /** The changes to fewer people that this page already accounts for, by version. */
  readonly changes?: ReadonlySet<string>;
};

export type SeenCards =
  | {
      readonly ok: true;
      readonly cards: readonly PublicCard[];
      readonly restricted?: true;
      /** Whom it was read for as a member: not a visitor, nor someone whose account is inactive. */
      readonly reader?: Did;
      /** Set for the owner alone: those of the cards that are in their repo now. */
      readonly open?: readonly PublicCard[];
      /** Set for the owner alone: how many of their cards could not be shown. */
      readonly leftOut?: number;
    }
  | { readonly ok: false; readonly reason: "pds_unreachable" | "authorization_unavailable" };

/** Which of a member's cards one viewer sees (./visible-cards.ts). */
export type VisibleCardsPort = {
  seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards>;
  /** Asked last, before anyone but the owner is answered with something of `page`; `reader` is that of what was seen. */
  narrowedSince(owner: Did, page: OwnerPage, reader: Did | undefined): Promise<"no" | "yes" | "unavailable">;
};

/**
 * What came of holding the recorded level to the page. `now`: it is the page's. `partly`: so it is, and something else of the
 * page could not be looked at, which has to be done again. `older`: the repo was in an older state
 * than one known here, and the level is for as few people as that one said. `kept`: so it was, and that state said more
 * people, who were not let in. `unread`: the page or the authorizer could not answer.
 */
export type PageReconciled = "now" | "partly" | "older" | "kept" | "unread";
