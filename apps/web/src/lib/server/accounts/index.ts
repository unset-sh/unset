import type { PictureChoice, SensitivePictures } from "#lib/image-library/sensitive.ts";
import type { SearchCategory, SearchFilters, SearchCapabilities } from "#lib/search.ts";
// What web needs from the member's account: signing in and out, who a session belongs to, and the profile. Routes see
// this contract only; backend/accounts.ts is its one adapter, over backend's internal API. Every refusal is a catalog code a
// page may show, so no backend word reaches a route.
import type { CommunityTab, RoleTab } from "../../community-tabs.ts";
import type { ReportReason } from "../../profile/report.ts";
import type { ErrorCode } from "../../errors/index.ts";
import type { Surface } from "@unset-sh/card-grid";
import type { Setting } from "@unset-sh/plugin-contract";
import type { OwnedCard, PublicCard } from "../../card-board/cards.ts";
import type { LibraryImageAddress } from "../../image-library/library-image.ts";
import type { ItemContent } from "../../card-board/content.ts";
import type { CardLayout } from "../../card-board/layout.ts";
import type { ChatSetup } from "../../shell/nav.ts";

/** unset's session transport contract, also published by the API: RFC 6750 §2.1 characters, 1–1024 bytes.
 * This checks transport only; the API decides authenticity. */
export const isSessionToken = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 1024 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);

/**
 * What an account is called. `handle` only when it verifies both ways; `lastHandle` is what it was while that can't be
 * checked: words to show, never a link.
 */
type HandleNames = { readonly handle?: string; readonly lastHandle?: string };

/** A profile, as the profile page shows it. */
export type Profile = HandleNames & {
  readonly did: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The CID of the picture the member chose as their avatar; absent shows the generated one. */
  readonly avatar?: string;
  /** A new member, still under the new-account limits: shown as a tag beside the name. */
  readonly newMember?: true;
};
/** The member's own profile with the version of its record, empty before there is one. */
export type OwnProfile = Profile & { readonly cid: string };

/**
 * One card in a save, in the page's reading order. An edit writes a text card's words: with an empty rkey and CID it
 * creates the card; an absent layout or surface keeps the stored one. A place only orders and lays out a saved card of
 * any kind. A restyle changes only its surface (and its layout when one is given). A content entry writes what a saved
 * card of any kind but text holds (#lib/card-board/content.ts), and its surface when one is given; with an empty rkey
 * and CID it creates a card of that kind, with its layout and surface. A delete names the CID it opened.
 */
export type DocumentDraft =
  | {
      readonly rkey: string;
      readonly cid: string;
      /** The record key a new card is made with. */
      readonly key?: string;
      /** Whom the editor showed as reading the card: the API writes nothing that more people would read. */
      readonly audience?: Visibility;
      readonly text: string;
      readonly layout?: CardLayout;
      readonly surface?: Surface;
    }
  | { readonly rkey: string; readonly cid: string; readonly place: true; readonly layout?: CardLayout }
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly key?: string;
      readonly audience?: Visibility;
      readonly content: ItemContent;
      readonly layout?: CardLayout;
      readonly surface?: Surface;
    }
  | {
      readonly rkey: string;
      readonly cid: string;
      readonly restyle: true;
      readonly surface: Surface;
      readonly layout?: CardLayout;
    }
  | { readonly rkey: string; readonly cid: string; readonly delete: true };

export type DocumentSave = {
  readonly saved: readonly { readonly rkey: string; readonly cid: string; readonly index: number }[];
  readonly deleted: readonly { readonly rkey: string; readonly index: number }[];
  /** Changed since the editor opened it, or a commit that may have landed: reload before saving again. */
  readonly conflicts: readonly { readonly rkey: string; readonly index: number }[];
  /** `field`, for a content entry, names the field refused inside its content ("items/3/uri"). */
  readonly refused: readonly {
    readonly rkey: string;
    readonly code: string;
    readonly index: number;
    readonly field?: string;
  }[];
  /** Not written; saving again is safe. A new card's rkey is empty in every list but `saved`. */
  readonly unsaved: readonly { readonly rkey: string; readonly index: number }[];
  /** Deletions that did not finish, whose cards nobody else sees any more. `again`: the server goes on trying. */
  readonly undeleted?: readonly { readonly rkey: string; readonly index: number; readonly again: boolean }[];
  readonly stopped?: "pds_unreachable" | "session_ended" | "scope_missing";
};

/**
 * A picture the API converted and keeps for a day (POST /me/images): the id a save's image use names as `draft`, and
 * the stored file's size in pixels.
 */
export type ImageDraft = { readonly id: string; readonly width: number; readonly height: number };

/** Who sent a picture, for the API's sealed evidence if it matches known abuse: their address and browser's user agent. */
export type UploadOrigin = { readonly address?: string; readonly userAgent?: string };

/**
 * Who sees a member's profile: everyone, their followers, their friends, the people they picked by hand ("People I
 * choose"), or only them; `signed-in` and `owner-only` are the earlier levels, `owner-only` the same as `only-me`.
 */
export type Visibility = "public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only";

/**
 * A member's Search and AI choices (Settings › Privacy): may search engines list their public page, may AI search show
 * it, and an optional search title and description. They count only while the page is public.
 */
export type SearchChoices = {
  readonly searchEngines: boolean;
  readonly aiSearch: boolean;
  readonly title?: string;
  readonly description?: string;
};
/** The search choice texts a refused save can name. */
export type SearchField = "title" | "description";

/**
 * How a public page meets search, as the API decides it per page: `indexable` only for a public page whose member let
 * search engines list it; the override title and description once they opted into either listing.
 */
export type SearchPresence = { readonly indexable: boolean; readonly title?: string; readonly description?: string };

/**
 * How a member's pages look (GET /me/style, and every public page): an accent and a typeface pairing, each a name the
 * web maps to brand colours and fonts. A stored value the API does not know reads as `default`.
 */
export type MemberStyle = {
  readonly accent: "default" | "blue" | "violet" | "rose" | "orange" | "green";
  readonly typography: "default" | "editorial" | "classic" | "mono" | "system";
};
/** The member's own look with its version, empty before they first choose one. */
export type OwnStyle = MemberStyle & { readonly cid: string };

/** Which listing: the sitemap's (search engines) or robots.txt's AI search Allow lines. */
export type ListingKind = "search-engines" | "ai-search";
/** A listed member: their DID and, when it verifies both ways, the handle their page is addressed by. */
export type ListedMember = { readonly did: string; readonly handle?: string };

/** A passkey or security key, as the Security page lists it. */
/** The member's preferences (GET /me/preferences); unset fields read as the lexicon's defaults. */
export type Preferences = {
  readonly searchCategory: SearchCategory;
  /** Whether results' pictures load straight from the sites that host them: never, on request, or always. */
  readonly externalContent: "never" | "click" | "always";
  readonly searchLanguage: string;
  readonly searchFreshness: SearchFilters["freshness"];
  readonly searchEnabledEngines: string[];
  readonly searchDisabledEngines: string[];
  readonly searchSafeSearch: SearchFilters["safeSearch"];
  readonly friendRequests: "anyone" | "followers" | "nobody";
  readonly followerCount: "public" | "followers" | "friends" | "chosen" | "only-me";
  readonly publicFollows: boolean;
  readonly publicFriends: boolean;
  /** What happens to a picture carrying each self-label: shown, blurred behind a button, or left out. */
  readonly sensitivePictures: SensitivePictures;
};

export type { PictureChoice, SensitivePictures };
/** A preferences edit: for pictures, only the labels it names change. */
export type PreferencesEdit = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

export type Passkey = {
  readonly id: string;
  readonly name?: string;
  /** Who made the authenticator, when its model is known. */
  readonly provider?: string;
  /** Kept in a password manager that syncs it between the member's devices. */
  readonly synced: boolean;
  readonly createdAt: string;
};

/** The member's ways to confirm a sensitive action (GET /me/confirmation-methods). */
export type ConfirmMethods = {
  readonly passkeys: number;
  readonly authenticator: boolean;
  readonly backupCodes: number;
  /** The proven address codes go to. */
  readonly email: string | null;
};

/** A one-time code the member types to confirm: from their authenticator app, an email, or a backup code. */
export type CodeMethod = "authenticator" | "email" | "backup";

/** One of the member's chat passkeys on unset.cc, as Settings › Security lists it. */
export type ChatPasskey = {
  readonly id: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  /** Holds a copy of the recovery key, so it can unlock messages; false once the key changed after it was added. */
  readonly unlocks: boolean;
};

/**
 * A started registration: `options` for the browser's `navigator.credentials.create`, and `ceremony`, which binds its
 * answer to this start. Web keeps `ceremony` in an HttpOnly cookie, never in the page.
 */
export type PasskeyRegistration = { readonly options: Record<string, unknown>; readonly ceremony: string };

/** One inbox entry, as the bell and the notifications page show it. No text the member typed; a plugin's notice has the plugin's. */
export type NotificationEntry = {
  readonly id: string;
  readonly reason: string;
  readonly topic: string | null;
  /** The DID of the member a follow or friend entry is about; an old entry has none. */
  readonly member?: string;
  /** The DID of the community a community's entry is about. */
  readonly community?: string;
  readonly text: string | null;
  /** The plugin a plugin's notice opens, and the place in its page; null for every other entry. */
  readonly plugin: string | null;
  readonly place: string | null;
  readonly sentAt: string;
  readonly seen: boolean;
};

/** One sender on Settings > Notifications. Security is locked on; a plugin carries its name and title. */
export type NotificationSource = {
  readonly source: string;
  readonly locked: boolean;
  readonly show: boolean;
  readonly badge: boolean;
  readonly plugin?: { readonly name: string; readonly title: string };
  readonly community?: { readonly did: string; readonly handle: string; readonly displayName?: string };
};

/** A change to one sender: the fields given are set. */
export type NotificationSourceChange = { readonly source: string; readonly show?: boolean; readonly badge?: boolean };

/** The newest page of the inbox. `count` is how many are unseen, capped at 10. `more` means older entries exist. */
export type NotificationPage = {
  readonly entries: readonly NotificationEntry[];
  readonly count: number;
  readonly more: boolean;
};

/** A member found by people search: only the public basics of their profile. `avatar` is the chosen picture's CID. */
/**
 * Something the member saved: a member's page, a community's page or a card (`owner` is absent once it is gone), any
 * other record (`record`, a plain link), or a place in a plugin's page (`place`, with no subject). `via` is the plugin
 * that saved it.
 */
export type Bookmark = {
  readonly key: string;
  readonly kind: "page" | "card" | "community" | "record" | "place";
  readonly subject?: string;
  readonly did?: string;
  readonly rkey?: string;
  readonly createdAt: string;
  readonly owner?: HandleNames & { readonly displayName?: string; readonly avatar?: string };
  readonly place?: { readonly plugin: { readonly name: string; readonly title: string }; readonly href: string };
  readonly via?: { readonly name: string; readonly title: string };
};

export type Person = HandleNames & {
  readonly did: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly avatar?: string;
};

/** One web search result. `url` is an http(s) link the API has already checked. */
export type WebResult = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly engines: string[];
  readonly author?: string;
  readonly publishedAt?: string;
  readonly imageUrl?: string;
  readonly thumbnailUrl?: string;
  readonly thumbnailProxy?: string;
  readonly previewProxy?: string;
  readonly width?: number;
  readonly height?: number;
  readonly format?: string;
  readonly duration?: string;
};

/** One of the member's pictures: one file, its library image records in either store, and the cards that use them. */
export type Picture = {
  /** The file's blob CID. */
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly createdAt: string;
  readonly records: readonly { readonly store: "public" | "private"; readonly rkey: string; readonly cid: string }[];
  /** `kind`: the card's kind, the last part of its content's $type (`pictures`, `article`, `projects`, `document`). */
  readonly uses: readonly { readonly store: "public" | "private"; readonly card: string; readonly kind: string }[];
  /** Deleted and not gone yet: nobody else sees it. The API tries `again`, or `asks` the member. */
  readonly deleting?: "again" | "asks";
};

/** Why a picture the member deleted is still theirs, and whether the API goes on by itself. */
export type PictureHeld = {
  readonly again: boolean;
  readonly reason: "pds_unreachable" | "session_ended" | "scope_missing" | "failed" | "card_kept";
};

/** One of the member's signed-in browsers, as Settings › Security lists it. */
export type Device = {
  readonly id: string;
  /** The browser this page is open in. */
  readonly current: boolean;
  /** "Firefox on macOS": the API's coarse name for it, made from its User-Agent at sign-in. */
  readonly label: string;
  readonly createdAt: string;
  /** Within a day: backend renews a session on its first use each day. */
  readonly lastActiveAt: string;
  /** Where it signed in from (IPv6 as its /64 prefix), or null after 30 days. */
  readonly address: string | null;
};

/** An agent that can act for the member, as Settings › Security lists it. */
export type ConnectedAgent = {
  readonly clientId: string;
  readonly name?: string;
  readonly scopes: readonly string[];
  readonly connectedAt?: string;
  /** When it last got a token; absent before its first. */
  readonly lastUsedAt?: string;
};

/** The profile fields a member edits. */
export type ProfileField = "displayName" | "description";

/** A change to the profile: each field named is set, and an empty one removed; at least one is named. */
/** `avatar`: a picture draft to show as the avatar, or null to go back to the generated one. */
export type ProfileEdit = { readonly [F in ProfileField]?: string } & { readonly avatar?: string | null };

/**
 * A refusal: the code a page shows, whether the session is gone (the cookie is cleared and the member signs in), and
 * for a refused profile edit, the field it was about.
 */
/** A card's own level (sh.unset.actor.page#cardRef `visibility`). */
export type CardLevel = Visibility;

/** Who the owner previews their page as. */
export type PreviewAudience = "public" | "followers" | "friends" | "chosen" | "me";

/** One side of a follow or friendship: none, asked and waiting for an answer, or accepted. */
export type Relation = "none" | "pending" | "accepted";
export type Inbox = {
  /** Friend requests waiting for the member's answer; a follow needs none. */
  readonly requests: readonly (Person & {
    readonly kind: "friend";
    readonly createdAt: string;
    readonly newMember?: true;
  })[];
  readonly notices: readonly (Person & { readonly kind: string; readonly createdAt: string })[];
  /** Asks for the next part, when this one is not the last. */
  readonly cursor?: string;
};

/** An article page's title, description, day and picture, each when the page names one. */
export type LinkPreview = {
  readonly title?: string;
  readonly description?: string;
  readonly publishedAt?: string;
  readonly picture?: { readonly type: string; readonly data: string; readonly alt?: string };
};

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
export type EmailStatus = "confirmed" | "unconfirmed" | "unknown";

/** The versions (dates) of the terms and the privacy notice a member agreed to (#lib/legal/documents.ts). */
export type LegalVersions = { readonly terms: string; readonly privacy: string };

/** A plugin Core offers, and what the member installed and granted (absent: not installed). */
export type Plugin = {
  readonly name: string;
  readonly version: string;
  readonly title: string;
  readonly description: string;
  /** Its author's DID. */
  readonly author: string;
  /** The author's handle when it verifies both ways. */
  readonly authorHandle?: string;
  /** Each operation it asks for, with what it lets the plugin do in the member's words (packages/plugin-contract). */
  readonly operations: readonly { readonly id: string; readonly consent: string }[];
  /** The SHA-256 that names its UI page (routes/(app)/plugins/[name]/frame/[ui]). */
  readonly ui: string;
  /** `authorChanged`: the member consented to another author, so it stays off until they add it again. */
  readonly installation?: {
    readonly enabled: boolean;
    readonly operations: readonly string[];
    readonly authorChanged: boolean;
  };
};

/** Whether the member can open the plugin: installed, enabled, and by the author they consented to. */
export const isOpenable = (plugin: Plugin): boolean =>
  plugin.installation?.enabled === true && !plugin.installation.authorChanged;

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

/** A plugin backend's answer, or why it did not finish. */
export type PluginOutcome =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

/** An agent asking the member for access, as the consent page shows it. */
export type AgentRequest = {
  readonly client: { readonly id: string; readonly name?: string };
  readonly scopes: readonly string[];
  /** Where the signed request sends the browser back to. */
  readonly returnTo: string;
};

/** One of today's allowances while limited: how many were used, null when unknown, and how many a day allows. */
export type Allowance = { readonly used: number | null; readonly limit: number };

/** The member's limits as a new member, and the ways to lift them early. */
export type Trust =
  | { readonly limited: false }
  | {
      readonly limited: true;
      readonly reason: "new" | "reported" | "moderator";
      /** When the limits lift by themselves; absent when only the ways or a moderator lift them. */
      readonly liftsAt?: string;
      readonly waysNeeded: number;
      readonly ways: {
        readonly strongSignIn: boolean;
        readonly networkHistory: boolean;
        readonly friend: boolean;
        readonly filledPage: boolean;
      };
      readonly today: { readonly follow: Allowance; readonly friend: Allowance; readonly upload: Allowance };
    };

export type Accounts = {
  /** The agent and scopes the authorization server's signed `oauthQuery` asks the member to allow. */
  agentRequest(
    token: string,
    deadline: AbortSignal,
    oauthQuery: string,
  ): Promise<{ ok: true; request: AgentRequest } | Refusal>;
  /** Records the member's answer; `url` returns their browser to the agent. */
  agentConsent(
    token: string,
    deadline: AbortSignal,
    oauthQuery: string,
    accept: boolean,
  ): Promise<{ ok: true; url: string } | Refusal>;
  /** The agents that can act for the member, newest first. */
  agents(token: string, deadline: AbortSignal): Promise<{ ok: true; agents: ConnectedAgent[] } | Refusal>;
  /** Cuts one agent off at once: its consent and every token it holds. */
  disconnectAgent(token: string, clientId: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** The authorization server's next address for an agent's authorize `search`, as the member if signed in. */
  agentAuthorize(
    token: string | undefined,
    deadline: AbortSignal,
    search: string,
  ): Promise<{ ok: true; location: string } | Refusal>;
  /** The authoritative public OAuth registration document, already JSON; no browser credentials are sent. */
  oauthClientMetadata(deadline: AbortSignal): Promise<string>;
  /** unset's did:web document, already JSON, or null where unset has no service identity. */
  serviceDidDocument(deadline: AbortSignal): Promise<string | null>;
  /** The authorization server's URL for `handle`, bound to this browser's `nonce`. */
  startSignIn(handle: string, nonce: string, deadline: AbortSignal): Promise<{ ok: true; url: string } | Refusal>;
  /** A new account at the deployment's sign-up server; the same callback signs it in. */
  startSignUp(nonce: string, deadline: AbortSignal): Promise<{ ok: true; url: string } | Refusal>;
  /**
   * The opaque token and expiry for the callback's `query`, when `nonce` is the one the sign-in started with.
   * `browser.userAgent`: the member's browser's, named with the session so Settings › Security can tell it apart.
   * `browser.address`: the address the sign-in came from, where web knows the visitor's own.
   */
  completeSignIn(
    query: string,
    nonce: string,
    browser: { readonly userAgent: string | null; readonly address: string | null },
    deadline: AbortSignal,
  ): Promise<{ ok: true; token: string; expiresAt: string } | Refusal>;
  /** Ends this session only; `ended` when there was none to end. */
  signOut(token: string, deadline: AbortSignal): Promise<"ok" | "ended" | Refusal>;
  /** The DID of a live session, when it ends unless used again, whether the member's email is confirmed, and the
   * legal versions they last agreed to (null: never), or null for none. Throws an AppError when backend cannot answer. */
  memberOf(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ did: string; expiresAt: string; email: EmailStatus; legal: LegalVersions | null } | null>;
  /** The origin of the server that holds the member's account (their OAuth issuer), or null when unknown. */
  signInServer(token: string, deadline: AbortSignal): Promise<string | null>;
  /** Records that the member agreed to these versions now. */
  acceptLegal(token: string, versions: LegalVersions, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Asks the member's sign-in server again, now, whether their email is confirmed. */
  checkEmail(token: string, deadline: AbortSignal): Promise<{ ok: true; email: EmailStatus } | Refusal>;
  profile(token: string, deadline: AbortSignal): Promise<{ ok: true; profile: OwnProfile } | Refusal>;
  /** The member's limits as a new member, looked at again now. */
  trust(token: string, deadline: AbortSignal): Promise<{ ok: true; trust: Trust } | Refusal>;
  /** A public profile for a DID or handle, and the cards the viewer may see that web can draw, in page order. */
  publicProfile(
    actor: string,
    deadline: AbortSignal,
    /** The viewer's session, so the API shows them the private cards they may see; none reads as a visitor. */
    token?: string,
    /** The owner's "Preview as": the page as that audience reads it; the API ignores it for anyone else. */
    previewAs?: PreviewAudience,
  ): Promise<
    | {
        ok: true;
        profile: Profile;
        cards: readonly PublicCard[];
        restricted?: true;
        /** Private for now: the member has not published the page yet. */
        unpublished?: true;
        search: SearchPresence;
        /** The member's look, whatever the viewer may see of the page. */
        style: MemberStyle;
      }
    | Refusal
  >;
  /**
   * The WebP file of a library image, by the address a card's image use names (owner DID, record key, record CID).
   * Backend checked it is that file and WebP; the bytes never change for that address. No session.
   */
  /** `token`: the viewer's session, for a private card's picture they may see. */
  libraryImage(
    image: LibraryImageAddress,
    deadline: AbortSignal,
    token?: string,
  ): Promise<{ ok: true; bytes: ArrayBuffer } | Refusal>;
  /** The WebP picture `did` chose as their avatar, only if its CID is `cid` when given. No session. */
  avatarImage(
    did: string,
    cid: string | undefined,
    deadline: AbortSignal,
  ): Promise<{ ok: true; bytes: ArrayBuffer } | Refusal>;
  /** `cid` is the version the edit was chosen over: a profile changed since is `profile.conflict`. */
  editProfile(
    token: string,
    edit: ProfileEdit & Pick<OwnProfile, "cid">,
    deadline: AbortSignal,
  ): Promise<{ ok: true; profile: OwnProfile } | Refusal>;
  /**
   * Every card on the member's page, in page order, including ones a public page would hide: empty cards, and cards
   * of a kind web does not know as `unknown`.
   */
  /** `versions`: the public copy of each card whose private one in `cards` differs from it. */
  ownCards(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; cards: readonly OwnedCard[]; versions?: readonly OwnedCard[] } | Refusal>;
  /**
   * Writes changed cards, new cards (an empty rkey) and deletes, and the page's order and layouts, in one commit. The
   * answer's rkey and CID replace the draft's.
   */
  /**
   * Who sees one card: its own level, or null to follow the page; the card may move between repo and space. `keep`: of
   * two versions of the card, `cid` is the one to keep.
   */
  setCardVisibility(
    token: string,
    rkey: string,
    cid: string,
    visibility: CardLevel | null,
    deadline: AbortSignal,
    keep?: boolean,
  ): Promise<
    | {
        ok: true;
        card: {
          readonly cid: string;
          readonly visibility?: CardLevel;
          readonly unfinished?: "moving";
          /** As `setVisibility`'s. */
          readonly late?: true;
        };
      }
    | Refusal
  >;
  saveDocuments(
    token: string,
    documents: readonly DocumentDraft[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; save: DocumentSave } | Refusal>;
  /**
   * Sends a picture's bytes (the received file itself, not a copy), which the API checks, converts and keeps as a
   * draft for a day; a save then publishes it by its id. Nothing reaches the member's PDS here.
   */
  uploadImage(
    token: string,
    picture: Blob,
    origin: UploadOrigin,
    deadline: AbortSignal,
  ): Promise<{ ok: true; draft: ImageDraft } | Refusal>;
  /** The member's pictures, newest first, read from their PDS. */
  pictures(token: string, deadline: AbortSignal): Promise<{ ok: true; pictures: readonly Picture[] } | Refusal>;
  /** Keeps picture draft `draft` in the member's pictures, privately (their personal space). */
  addPicture(token: string, draft: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Takes picture `file` out of every card that shows it, then deletes it. `records`: its records' keys. `held`: nobody
   * else sees it from now on, and it is not deleted yet (the API's PictureHeldBody).
   */
  deletePicture(
    token: string,
    file: string,
    records: readonly string[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; held?: PictureHeld } | Refusal>;
  /** Ends a deletion that is not done: the cards that still hold the picture show it again. */
  keepPicture(token: string, file: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** A draft of one of the member's own library images (record `rkey` at version `cid`), for a card. */
  libraryDraft(
    token: string,
    record: { readonly rkey: string; readonly cid: string },
    origin: UploadOrigin,
    deadline: AbortSignal,
  ): Promise<{ ok: true; draft: ImageDraft } | Refusal>;
  /** Who sees the member's profile, as their main page chooses it. `unfinished`: as a card's (OwnedCard). */
  visibility(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; visibility: Visibility; chosen?: boolean; unfinished?: OwnedCard["unfinished"] } | Refusal>;
  /**
   * `unmoved`: cards that could not be moved to match the new level yet; choosing again retries. `late`: the choice is
   * saved, and those it lets in may get some cards a little later, without the member doing anything.
   */
  setVisibility(
    token: string,
    visibility: Visibility,
    deadline: AbortSignal,
  ): Promise<
    { ok: true; visibility: Visibility; unmoved?: number; unfinished?: OwnedCard["unfinished"]; late?: true } | Refusal
  >;
  preferences(token: string, deadline: AbortSignal): Promise<{ ok: true; preferences: Preferences } | Refusal>;
  /** Sets the preferences given and keeps the rest; answers them all as stored. */
  setPreferences(
    token: string,
    edit: PreferencesEdit,
    deadline: AbortSignal,
  ): Promise<{ ok: true; preferences: Preferences } | Refusal>;
  /** The look the member chose for their pages; no choice reads as `default`. */
  style(token: string, deadline: AbortSignal): Promise<{ ok: true; style: OwnStyle } | Refusal>;
  /**
   * Sets the fields given and keeps the other; answers the look as saved. `cid` is the version the edit was chosen over:
   * a look changed since is `style.conflict`.
   */
  setStyle(
    token: string,
    edit: Partial<MemberStyle> & Pick<OwnStyle, "cid">,
    deadline: AbortSignal,
  ): Promise<{ ok: true; style: OwnStyle } | Refusal>;
  /** The member's follow and friendship with `did` (none, asked and waiting, or accepted), and whether they blocked or muted it. */
  relationship(
    token: string,
    did: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; follow: Relation; friend: Relation; blocked: boolean; muted: boolean } | Refusal>;
  /** Blocks or mutes `did` (`on: true`), or lifts it; `waiting` as in `setChosen`. */
  setSafety(
    token: string,
    did: string,
    which: "block" | "mute",
    on: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true; on: boolean; waiting?: true } | Refusal>;
  /** The accounts the member blocked and muted, named where their profiles read. */
  hidden(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; blocked: readonly Person[]; muted: readonly Person[] } | Refusal>;
  /**
   * The member's bookmarks, newest first, from `cursor` on; with `subject`, only the bookmark of that page or card; with
   * `owner`, every card saved from that DID's page.
   */
  bookmarks(
    token: string,
    query: { readonly subject?: string; readonly cursor?: string; readonly owner?: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true; bookmarks: readonly Bookmark[]; cursor?: string } | Refusal>;
  /** Bookmarks a page or card (its at:// address); saving it again keeps the first. */
  addBookmark(token: string, subject: string, deadline: AbortSignal): Promise<{ ok: true; key: string } | Refusal>;
  removeBookmark(token: string, key: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** What an article's https page says about itself, read once by backend; the picture comes as its bytes. */
  linkPreview(token: string, uri: string, deadline: AbortSignal): Promise<{ ok: true; preview: LinkPreview } | Refusal>;
  /** The DIDs of unset's own accounts, which carry the official badge; none when the API does not answer. */
  officialAccounts(deadline: AbortSignal): Promise<readonly string[]>;
  /** A community by its handle or DID, as anyone sees it; without `about`, only its members may read who it is. */
  community(
    actor: string,
    deadline: AbortSignal,
  ): Promise<
    | {
        ok: true;
        community: {
          did: string;
          handle: string;
          about?: { displayName: string; description?: string; avatar?: string };
        };
      }
    | Refusal
  >;
  /** The newest communities anyone can find, those whose about is public; none while communities are not set up. */
  listedCommunities(deadline: AbortSignal): Promise<{ ok: true; communities: readonly ListedCommunity[] } | Refusal>;
  /** Founds a community with the member as its founder; `name` is its address's first label. */
  foundCommunity(
    token: string,
    community: {
      readonly name: string;
      readonly displayName: string;
      readonly description?: string;
      readonly joinPolicy?: JoinPolicy;
    },
    deadline: AbortSignal,
  ): Promise<{ ok: true; did: string; handle: string } | Refusal>;
  /** Changes how people join a community, for a member whose roles let them change its settings. */
  setCommunityJoinPolicy(
    token: string,
    actor: string,
    joinPolicy: JoinPolicy,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** A community's avatar, null for none, with the version (`cid`) a change to it names. */
  communityAvatar(
    token: string,
    actor: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; avatar: string | null; cid: string } | Refusal>;
  /**
   * Makes the member's picture draft (POST /me/images) a community's avatar, or takes its avatar away (null), for a
   * member whose roles let them change its settings. `cid` is the version it was chosen over: a community changed since
   * is `profile.conflict`.
   */
  setCommunityAvatar(
    token: string,
    actor: string,
    change: { readonly draft: string | null; readonly cid: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** A community's rules and the questions people asking to join it answer; anyone may read them. */
  communityJoinForm(actor: string, deadline: AbortSignal): Promise<{ ok: true; form: JoinForm } | Refusal>;
  /** Replaces a community's join form, for a member whose roles let them write its Public space. */
  saveCommunityJoinForm(
    token: string,
    actor: string,
    form: JoinForm,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** Asks to join a community that approves members, with an answer to each of its join form's questions. */
  askToJoinCommunity(
    token: string,
    actor: string,
    answers: readonly string[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; standing: CommunityStanding } | Refusal>;
  /** The communities the member is in, as the group host lists them for them. */
  myCommunities(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; communities: readonly CommunitySummary[] } | Refusal>;
  /** Where the member stands with a community; `join` asks to join it first, `leave` leaves it or withdraws the ask. */
  communityStanding(
    token: string,
    actor: string,
    change: "read" | "join",
    deadline: AbortSignal,
  ): Promise<{ ok: true; standing: CommunityStanding } | Refusal>;
  leaveCommunity(token: string, actor: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** What follows a new community's name in its handle, such as `.c.unset.name`. */
  communityHandleDomain(deadline: AbortSignal): Promise<{ ok: true; domain: string } | Refusal>;
  /** Lets someone who asked to join a community in, or turns them down, for a member whose roles admit people. */
  answerJoinRequest(
    token: string,
    actor: string,
    requester: string,
    admit: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** A community's members, for a member the group host lets read them. */
  communityMembers(
    token: string,
    actor: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; members: readonly CommunityMember[] } | Refusal>;
  /** A community's activity, newest first, fifty at a time, for a member the group host lets read its members. */
  communityActivity(
    token: string,
    actor: string,
    cursor: string | undefined,
    deadline: AbortSignal,
  ): Promise<{ ok: true; entries: readonly CommunityActivity[]; cursor?: string } | Refusal>;
  /** A community tab's cards with the keys a save names them by, for a member who may edit the tab as the group. */
  communityTabCards(
    token: string,
    actor: string,
    tab: CommunityTab,
    deadline: AbortSignal,
  ): Promise<{ ok: true; cards: readonly OwnedCard[] } | Refusal>;
  /** A community tab's pictures, newest first, and the community's DID, for a member who may edit the tab as the group. */
  communityTabPictures(
    token: string,
    actor: string,
    tab: CommunityTab,
    deadline: AbortSignal,
  ): Promise<{ ok: true; did: string; pictures: readonly TabPicture[] } | Refusal>;
  /** Saves a community tab as `saveDocuments` saves the member's own page, written as the group. */
  saveCommunityTab(
    token: string,
    actor: string,
    tab: CommunityTab,
    documents: readonly DocumentDraft[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; save: DocumentSave } | Refusal>;
  /** The cards on a community's Public tab, for anyone; or on a role tab, read as the member `token` names. */
  communityTab(
    actor: string,
    tab: { readonly tab: "public" } | { readonly tab: RoleTab; readonly token: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true; cards: readonly PublicCard[] } | Refusal>;
  /** Reports an account (DID) or one record (at:// URI) to unset's moderators, as the member. */
  report(
    token: string,
    subject: string,
    reason: ReportReason,
    details: string | undefined,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** Files a signed-out visitor's report of an account (DID) or one record (at:// URI) in unset's own name. */
  visitorReport(
    report: {
      readonly subject: string;
      readonly reason: ReportReason;
      readonly details?: string;
      readonly contact?: string;
    },
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** Follows `did` or asks them to be friends (`ask: true`), or withdraws or ends it; `waiting` as in `setChosen`. */
  relate(
    token: string,
    did: string,
    kind: "follow" | "friend",
    ask: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true; state: Relation; waiting?: true } | Refusal>;
  /** Any account's DID and handle, by handle or DID; it need not use unset. */
  identity(
    actor: string,
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; did: string; handle?: string } | Refusal>;
  /** Who the member picked for their "People I choose" pages, by DID. */
  chosen(token: string, deadline: AbortSignal): Promise<{ ok: true; members: readonly string[] } | Refusal>;
  /**
   * Adds `did` to who the member picked (`on: true`), or takes it off; anyone on the network. `waiting`: it holds on
   * unset, and the member's data server is still to be told.
   */
  setChosen(
    token: string,
    did: string,
    on: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true; waiting?: true } | Refusal>;
  /** Requests and notices others left for the member, read now. */
  /** One part of the member's inbox: the first, or the one `cursor` asks for. */
  inbox(token: string, deadline: AbortSignal, cursor?: string): Promise<{ ok: true; inbox: Inbox } | Refusal>;
  /** Approves or denies one friend request. */
  answer(token: string, did: string, approved: boolean, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** The member's Search and AI choices; both off until they turn one on. */
  searchChoices(token: string, deadline: AbortSignal): Promise<{ ok: true; choices: SearchChoices } | Refusal>;
  /** Replaces them; a refused text names its `field`. */
  setSearchChoices(
    token: string,
    choices: SearchChoices,
    deadline: AbortSignal,
  ): Promise<{ ok: true; choices: SearchChoices } | Refusal>;
  /**
   * The members whose page is public and who turned `kind` on, capped by the API. No session. Throws an AppError when
   * the list cannot be had, so a caller never mistakes a failure for nobody.
   */
  listedMembers(kind: ListingKind, deadline: AbortSignal): Promise<readonly ListedMember[]>;
  passkeys(token: string, deadline: AbortSignal): Promise<{ ok: true; passkeys: Passkey[] } | Refusal>;
  /** Starts adding a passkey. Refused with `security.sign_in_again` when the sign-in is more than a day old. */
  startPasskey(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; registration: PasskeyRegistration } | Refusal>;
  /** Finishes it with the authenticator's answer, WebAuthn's `RegistrationResponseJSON`, checked by backend. */
  addPasskey(
    token: string,
    answer: { readonly ceremony: string; readonly response: Record<string, unknown>; readonly name?: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true; passkey: Passkey } | Refusal>;
  renamePasskey(
    token: string,
    id: string,
    name: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; passkey: Passkey } | Refusal>;
  removePasskey(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Starts a passkey assertion for this session: `options` for `navigator.credentials.get`, `ceremony` kept here. */
  startPasskeyCheck(token: string, deadline: AbortSignal): Promise<{ ok: true; check: PasskeyRegistration } | Refusal>;
  /**
   * Finishes it with WebAuthn's `AuthenticationResponseJSON`: this session may change passkeys or open chat for 5 min.
   * `chatReset`: the chat hop's one-time value whose "Start setup again" it is made for, once.
   */
  checkPasskey(
    token: string,
    answer: { readonly ceremony: string; readonly response: Record<string, unknown>; readonly chatReset?: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  confirmMethods(token: string, deadline: AbortSignal): Promise<{ ok: true; methods: ConfirmMethods } | Refusal>;
  /** Starts an authenticator app: its `otpauth:` URI and backup codes, shown once. */
  startAuthenticator(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; uri: string; backupCodes: readonly string[] } | Refusal>;
  finishAuthenticator(token: string, code: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  removeAuthenticator(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  newBackupCodes(token: string, deadline: AbortSignal): Promise<{ ok: true; backupCodes: readonly string[] } | Refusal>;
  /** Mails a code to `email`, which becomes the member's address once `verifySecurityEmail` takes it. */
  startSecurityEmail(token: string, email: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  verifySecurityEmail(token: string, code: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  removeSecurityEmail(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Mails a confirmation code to the member's proven address. */
  sendConfirmCode(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Confirms with a code: this session may change passkeys, open chat or delete the account for 5 min. */
  checkCode(
    token: string,
    answer: { readonly method: CodeMethod; readonly code: string; readonly chatReset?: string },
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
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
  /** The plugins Core offers and the member's installations of them. */
  plugins(token: string, deadline: AbortSignal): Promise<{ ok: true; plugins: Plugin[] } | Refusal>;
  /** Installs a plugin, or changes its grants, to exactly `operations`, consenting to `author`, the DID the member saw. */
  installPlugin(
    token: string,
    name: string,
    operations: readonly string[],
    author: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  removePlugin(token: string, name: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** An installed plugin's UI page, to be served only into a sandboxed frame (routes/(app)/plugins). */
  pluginUi(
    token: string,
    name: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; html: string; hash: string } | Refusal>;
  invokePlugin(
    token: string,
    name: string,
    input: unknown,
    deadline: AbortSignal,
  ): Promise<{ ok: true; outcome: PluginOutcome } | Refusal>;
  /** An installed plugin's options as Core draws them, and the member's value for each. */
  pluginSettings(
    token: string,
    name: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; settings: readonly Setting[]; values: Readonly<Record<string, boolean | string>> } | Refusal>;
  savePluginSettings(
    token: string,
    name: string,
    values: Readonly<Record<string, boolean | string>>,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** The member's signed-in browsers, newest first. Refused with `devices.sign_in_again` after a day. */
  devices(token: string, deadline: AbortSignal): Promise<{ ok: true; devices: Device[] } | Refusal>;
  /** Signs out another of the member's browsers; this one signs out with `signOut` instead. */
  endDevice(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Signs out every other browser and, for now, disconnects every agent; needs a confirmation in the last five minutes. */
  endOtherDevices(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** The member's chat passkeys; none when chat is not configured or they have no chat account. */
  chatPasskeys(token: string, deadline: AbortSignal): Promise<{ ok: true; passkeys: ChatPasskey[] } | Refusal>;
  /** Deletes one and its copy of the recovery key; needs a passkey step-up in the last five minutes. */
  removeChatPasskey(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Deletes the old messages the member's chat key resets kept, for good; needs a passkey step-up in the last five
   * minutes, and no other confirmation counts.
   */
  deleteChatHistory(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Deletes the member's unset.sh account and everything unset.sh keeps about them; their AT Protocol account stays on
   * their sign-in server. Refused with `account.sign_in_again` when the sign-in is more than a day old.
   */
  /**
   * With `records`, every record unset wrote on the member's PDS goes first; if that fails, nothing is deleted.
   * `finished: false`: the member is signed out everywhere and the rest is deleted without them.
   */
  deleteAccount(
    token: string,
    deadline: AbortSignal,
    records: boolean,
  ): Promise<{ ok: true; finished: boolean } | Refusal>;
  /** The pending deletion request, how long a new one waits and stays usable, and what deletion removes and keeps. */
  deletionState(token: string, deadline: AbortSignal): Promise<{ ok: true; state: DeletionState } | Refusal>;
  /**
   * Asks to delete the account without a confirmation, for a member who cannot use theirs. Refused with
   * `account.request_sign_in_again` past ten minutes from sign-in, and `account.not_needed` when they can delete now.
   */
  requestDeletion(token: string, deadline: AbortSignal): Promise<{ ok: true; request: DeletionRequest } | Refusal>;
  /** Cancels the pending deletion request; `account.no_request` when none is pending. */
  cancelDeletion(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Everything unset.sh keeps about the member, as one JSON object to download as it is. Refused with
   * `export.sign_in_again` when the sign-in is more than a day old.
   */
  exportData(token: string, deadline: AbortSignal): Promise<{ ok: true; data: object } | Refusal>;
  /** The caller's notifications, newest first, at most `limit`. */
  notifications(
    token: string,
    deadline: AbortSignal,
    limit: number,
  ): Promise<{ ok: true; list: NotificationPage } | Refusal>;
  /** Marks the inbox seen up to `upTo`. An id this browser may not see marks nothing. */
  markNotificationsSeen(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
  /** Deletes the named entries this browser may see. */
  dismissNotifications(token: string, deadline: AbortSignal, ids: readonly string[]): Promise<{ ok: true } | Refusal>;
  /** Deletes every visible entry sent no later than `upTo`. */
  dismissNotificationsUpTo(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
  /** The senders that may notify the caller, and whether each is shown and counted on the badge. */
  notificationSettings(
    token: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true; sources: readonly NotificationSource[] } | Refusal>;
  /** Sets the given senders' choices and keeps the rest. */
  setNotificationSettings(
    token: string,
    deadline: AbortSignal,
    changes: readonly NotificationSourceChange[],
  ): Promise<{ ok: true; sources: readonly NotificationSource[] } | Refusal>;
  /** Up to 10 results from the wider web for `query` (1 to 256 characters). */
  searchWeb(
    token: string,
    deadline: AbortSignal,
    query: string,
    page?: number,
    category?: SearchCategory,
    filters?: Partial<SearchFilters>,
  ): Promise<{ ok: true; results: WebResult[]; partial: boolean } | Refusal>;
  searchCapabilities(token: string, deadline: AbortSignal): Promise<({ ok: true } & SearchCapabilities) | Refusal>;
  searchMedia(
    token: string,
    deadline: AbortSignal,
    path: string,
  ): Promise<{ ok: true; bytes: ArrayBuffer; contentType: string } | Refusal>;
  /**
   * Up to 24 members whose handle, name or description holds `query`; null lists the latest profile edits. A visitor passes no
   * token. `next` is the page after `page`, while there is one.
   */
  searchPeople(
    token: string | undefined,
    deadline: AbortSignal,
    query: string | null,
    page: number,
    order?: PeopleOrder,
  ): Promise<{ ok: true; results: Person[]; next: number | null } | Refusal>;
};

/** How a people list runs after handle prefixes: by latest profile edit, or newest member first. */
export type PeopleOrder = "updated" | "joined";

export type CommunitySummary = {
  readonly did: string;
  readonly handle: string;
  readonly displayName?: string;
};

export type ListedCommunity = {
  readonly did: string;
  readonly handle: string;
  readonly displayName: string;
  readonly description?: string;
};

/** How people join a community: at once, by asking an admin, or by invitation only. */
export type JoinPolicy = "open" | "approval" | "invite";

export type CommunityStanding = {
  readonly status: "member" | "pending" | "none";
  /** The card tabs the member's roles read, widest first. */
  readonly tabs: readonly CommunityTab[];
  readonly joinPolicy?: JoinPolicy;
  readonly memberCount?: number;
  readonly admits: boolean;
  /** The requests waiting, for one who admits. */
  readonly requests?: readonly (HandleNames & {
    readonly did: string;
    readonly createdAt: string;
    /** What they wrote with the request: each join form question with their answer. */
    readonly message?: string;
  })[];
};

/** What a community shows people asking to join: its rules, and the questions they answer. */
export type JoinForm = {
  readonly rules: readonly { readonly title: string; readonly text?: string }[];
  readonly questions: readonly string[];
};

/** A picture in a community tab, by its image record, drawn through /images with the community's DID. */
export type TabPicture = {
  readonly rkey: string;
  readonly cid: string;
  readonly width: number;
  readonly height: number;
};

/** Something that happened in a community: someone joined, or (to whoever admits people) someone asks to join. */
export type CommunityActivity = HandleNames & {
  readonly kind: "joined" | "asked";
  readonly did: string;
  readonly at: string;
  readonly message?: string;
};

export type CommunityMember = HandleNames & {
  readonly did: string;
  readonly roles: readonly string[];
};

/** A request to delete the account without a confirmation: made, usable from, and lapsing at (ISO times). */
export type DeletionRequest = {
  readonly requestedAt: string;
  readonly deletableFrom: string;
  readonly expiresAt: string;
};

export type DeletionState = {
  readonly request: DeletionRequest | null;
  readonly waitS: number;
  readonly windowS: number;
  readonly deleted: readonly string[];
  readonly kept: readonly string[];
};
