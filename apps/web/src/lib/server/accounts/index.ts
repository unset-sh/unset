// The names web has for what the API answers and takes, and web's own words around them. What a route answers is read
// from the route's own type, so a change in the API reaches every caller without a second copy here. The calls
// themselves are in ../backend, one function each; every refusal is a catalog code a page may show.
import type { PictureChoice, SensitivePictures } from "#lib/image-library/sensitive.ts";
import type { Answer, Api } from "../backend/client.ts";
import type { ErrorCode } from "../../errors/index.ts";
import type { Surface } from "@unset-sh/card-grid";
import type { ItemContent } from "../../card-board/content.ts";
import type { CardLayout } from "../../card-board/layout.ts";
import type { ChatSetup } from "../../shell/nav.ts";

/** unset's session transport contract, also published by the API: RFC 6750 §2.1 characters, 1–1024 bytes.
 * This checks transport only; the API decides authenticity. */
export const isSessionToken = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 1024 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);

/** The member's own profile with the version of its record, empty before there is one. */
export type OwnProfile = Answer<Api["me"]["profile"]["get"]>;

/**
 * One card in a save, in the page's reading order. An edit writes a text card's words: with an empty rkey and CID it
 * creates the card; an absent layout or surface keeps the stored one. A place only orders and lays out a saved card of
 * any kind. A restyle changes only its surface (and its layout when one is given). A content entry writes what a saved
 * card of any kind but text holds (#lib/card-board/content.ts), and its surface when one is given; with an empty rkey
 * and CID it creates a card of that kind, with its layout and surface. A delete names the CID it opened.
 */
/** Where the editor may find a stored card it moves (null: with no layout): found elsewhere, it is a conflict. */
type PlacedFrom = (CardLayout | null)[];
export type DocumentDraft =
  | {
      readonly rkey: string;
      readonly cid: string;
      /** The record key a new card is made with. */
      readonly key?: string;
      /** Whom the editor showed as reading the card: the API writes nothing that more people would read. */
      readonly audience?: Visibility;
      readonly text: string;
      /** The versions the editor had of the pictures the text shows. */
      readonly pictures?: { readonly uri: string; readonly cid: string }[];
      readonly layout?: CardLayout;
      readonly from?: PlacedFrom;
      readonly surface?: Surface;
    }
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly place: true;
      readonly layout?: CardLayout;
      readonly from?: PlacedFrom;
    }
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly key?: string;
      readonly audience?: Visibility;
      readonly content: ItemContent;
      readonly layout?: CardLayout;
      readonly from?: PlacedFrom;
      readonly surface?: Surface;
    }
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly restyle: true;
      readonly surface: Surface;
      readonly layout?: CardLayout;
      readonly from?: PlacedFrom;
    }
  | { readonly rkey: string; readonly cid: string; readonly delete: true };

export type DocumentSave = Answer<Api["me"]["page"]["documents"]["patch"]>;
/** What a save answers the editor. `session_ended` is the member's AT Protocol grant; `signed_out` is this browser. */
export type PageSave = Omit<DocumentSave, "stopped"> & {
  readonly stopped?: NonNullable<DocumentSave["stopped"]> | "signed_out";
};

/**
 * A picture the API converted and keeps for a day (POST /me/images): the id a save's image use names as `draft`, and
 * the stored file's size in pixels.
 */
export type ImageDraft = Answer<Api["me"]["images"]["post"], 201>;

/** Who sent a picture, for the API's sealed evidence if it matches known abuse: their address and browser's user agent. */
export type UploadOrigin = { readonly address?: string; readonly userAgent?: string };

/**
 * Who sees a member's profile: everyone, their followers, their friends, the people they picked by hand ("People I
 * choose"), or only them; `signed-in` and `owner-only` are the earlier levels, `owner-only` the same as `only-me`.
 */
export type Visibility = Answer<Api["me"]["page"]["get"]>["visibility"];

/**
 * A member's Search and AI choices (Settings › Privacy): may search engines list their public page, may AI search show
 * it, and an optional search title and description. They count only while the page is public.
 */
export type SearchChoices = Answer<Api["me"]["discoverability"]["get"]>;
/** The search choice texts a refused save can name. */
export type SearchField = "title" | "description";

/** Which listing: the sitemap's (search engines) or robots.txt's AI search Allow lines. */
export type ListingKind = Api["discoverable-profiles"]["get"]["query"]["for"];
/** A listed member: their DID and, when it verifies both ways, the handle their page is addressed by. */
export type ListedMember = Answer<Api["discoverable-profiles"]["get"]>["data"][number];

/** The member's preferences (GET /me/preferences); unset fields read as the lexicon's defaults. */
export type Preferences = Answer<Api["me"]["preferences"]["get"]>;

export type { PictureChoice, SensitivePictures };
/** The member's ways to confirm a sensitive action (GET /me/confirmation-methods). */
export type ConfirmMethods = Answer<Api["me"]["confirmation-methods"]["get"]>;

/** A one-time code the member types to confirm: from their authenticator app, an email, or a backup code. */
export type CodeMethod = Api["me"]["confirmations"]["post"]["body"]["method"];

/** One of the member's chat passkeys on unset.cc, as Settings › Security lists it. */
export type ChatPasskey = {
  readonly id: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  /** Holds a copy of the recovery key, so it can unlock messages; false once the key changed after it was added. */
  readonly unlocks: boolean;
};

/** One inbox entry, as the bell and the notifications page show it. No text the member typed; a plugin's notice has the plugin's. */
export type NotificationEntry = Answer<Api["me"]["notifications"]["get"]>["data"][number];

/** One sender on Settings > Notifications. Security is locked on; a plugin carries its name and title. */
export type NotificationSource = Answer<Api["me"]["notification-settings"]["get"]>["data"][number];

/** A change to one sender: the fields given are set. */
export type NotificationSourceChange = Api["me"]["notification-settings"]["patch"]["body"]["changes"][number];

/** The profile fields a member edits. */
export type ProfileField = "displayName" | "description";

/** A change to the profile: each field named is set, and an empty one removed; at least one is named.
 * `avatar`: a picture draft to show as the avatar, or null to go back to the generated one. */
export type ProfileEdit = Omit<Api["me"]["profile"]["patch"]["body"], "cid">;

/** A card's own level (sh.unset.actor.page#cardRef `visibility`). */
export type CardLevel = Visibility;

/** Who the owner previews their page as. */
export type PreviewAudience = NonNullable<Api["users"][":actor"]["profile"]["get"]["query"]["as"]>;

/**
 * A refusal: the code a page shows, whether the session is gone (the cookie is cleared and the member signs in), and
 * for a refused profile edit, the field it was about.
 */
export type Refusal = {
  readonly ok: false;
  readonly code: ErrorCode;
  readonly sessionEnded?: true;
  readonly field?: ProfileField | SearchField;
};

/**
 * Whether the member's email is confirmed, as their sign-in server (their PDS) last said; backend asks it, caches the
 * answer and never keeps the address. `unknown`: it has not said (a sign-in from before unset.sh asked to read it,
 * or a server that has not answered yet).
 */
export type EmailStatus = Answer<Api["me"]["session"]["get"]>["email"];

/** The versions (dates) of the terms and the privacy notice a member agreed to (#lib/legal/documents.ts). */
export type LegalVersions = Api["me"]["legal"]["put"]["body"];

/** A plugin Core offers, and what the member installed and granted (absent: not installed). */
export type Plugin = Answer<Api["me"]["plugins"]["get"]>["data"][number];

/** Whether the member can open the plugin: installed, enabled, and by the author they consented to. */
export const isOpenable = (plugin: Plugin): boolean =>
  !plugin.switchedOff &&
  plugin.installation?.enabled === true &&
  !plugin.installation.authorChanged &&
  !plugin.installation.askAgain;

/** Whether removing the plugin was begun and did not finish: it is off, and what it stored may be left. */
export const isRemovalUnfinished = (plugin: Plugin): boolean =>
  plugin.installation?.enabled === false && !plugin.installation.authorChanged;

/** Who wrote the plugin, as shown beside its name: the verified handle, or the DID. */
export const authorLabel = (plugin: Plugin): string =>
  plugin.authorHandle === undefined ? plugin.author : `@${plugin.authorHandle}`;

/**
 * What an installed plugin asks for that the member has not allowed: a permission they left unticked, or one a newer
 * version added since they saved. Each stays refused until they allow it. Empty for a plugin not installed.
 */
export const notAllowed = (plugin: Plugin): readonly string[] =>
  plugin.installation === undefined
    ? []
    : plugin.operations.filter((op) => !plugin.installation?.operations.includes(op.id)).map((op) => op.consent);

/** The member's limits as a new member, and the ways to lift them early. */
export type Trust = Answer<Api["me"]["trust"]["get"]>;

/** What web asks of chat, written out while chat stays as it is. */
export type ChatAccounts = {
  /**
   * A 60-second chat sign-in ticket for the door, bound to `state`, the one-time value the door set in this browser.
   * `stepUp`: the member chose their recovery key, so the unset.sh passkey step-up is needed even with a chat passkey.
   * `reset`: "Start setup again"'s ticket, which only an assertion made for this `state` signs.
   */
  chatTicket(
    token: string,
    state: string,
    flags: { readonly stepUp: boolean; readonly reset?: true; readonly forceReset?: true },
    deadline: AbortSignal,
  ): Promise<{ ok: true; ticket: string } | Refusal>;
  /** How many of the member's conversations have new messages; null when it is not known (chat down included). */
  chatCount(token: string, deadline: AbortSignal): Promise<number | null>;
  /** Where the member's messages setup stands, for the "!" on Messages; null when it is not known (chat down included). */
  chatSetup(token: string, deadline: AbortSignal): Promise<ChatSetup | null>;
  /** The member's chat passkeys; none when chat is not configured or they have no chat account. */
  chatPasskeys(token: string, deadline: AbortSignal): Promise<{ ok: true; passkeys: ChatPasskey[] } | Refusal>;
  /** Deletes one and its copy of the recovery key; needs a passkey step-up in the last five minutes. */
  removeChatPasskey(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Deletes the old messages the member's chat key resets kept, for good; needs a passkey step-up in the last five
   * minutes, and no other confirmation counts.
   */
  deleteChatHistory(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
};

/** How a people list runs after handle prefixes: by latest profile edit, or newest member first. */
export type PeopleOrder = NonNullable<Api["search"]["people"]["get"]["query"]["order"]>;

/** How people join a community: at once, by asking an admin, or by invitation only. */
export type JoinPolicy = NonNullable<Answer<Api["me"]["communities"][":actor"]["get"]>["joinPolicy"]>;

/** What a community shows people asking to join: its rules, and the questions they answer. */
export type JoinForm = Answer<Api["communities"][":actor"]["join-form"]["get"]>;

/** A request to delete the account without a confirmation: made, usable from, and lapsing at (ISO times). */
export type DeletionRequest = NonNullable<DeletionState["request"]>;

export type DeletionState = Answer<Api["me"]["account"]["deletion-request"]["get"]>;
