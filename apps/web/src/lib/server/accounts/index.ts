// The names web has for what the API answers and takes, and web's own words around them. What a route answers is read
// from the route's own type, so a change in the API reaches every caller without a second copy here. The calls
// themselves are in ../backend, one function each; every refusal is a catalog code a page may show.
import type { PictureChoice, SensitivePictures } from "#lib/image-library/sensitive.ts";
import type { CommunityTab } from "../../community-tabs.ts";
import type { ReportReason } from "../../profile/report.ts";
import type { Answer, Api } from "../backend/client.ts";
import type { ErrorCode } from "../../errors/index.ts";
import type { Surface } from "@unset-sh/card-grid";
import type { OwnedCard } from "../../card-board/cards.ts";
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

export type DocumentSave = Answer<Api["me"]["page"]["documents"]["patch"]>;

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
export type ListingKind = "search-engines" | "ai-search";
/** A listed member: their DID and, when it verifies both ways, the handle their page is addressed by. */
export type ListedMember = Answer<Api["discoverable-profiles"]["get"]>["data"][number];

/** The member's preferences (GET /me/preferences); unset fields read as the lexicon's defaults. */
export type Preferences = Answer<Api["me"]["preferences"]["get"]>;

export type { PictureChoice, SensitivePictures };
/** A preferences edit: for pictures, only the labels it names change. */
export type PreferencesEdit = Partial<Omit<Preferences, "sensitivePictures">> & {
  readonly sensitivePictures?: Partial<SensitivePictures>;
};

/** The member's ways to confirm a sensitive action (GET /me/confirmation-methods). */
export type ConfirmMethods = Answer<Api["me"]["confirmation-methods"]["get"]>;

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

/** One inbox entry, as the bell and the notifications page show it. No text the member typed; a plugin's notice has the plugin's. */
export type NotificationEntry = Answer<Api["me"]["notifications"]["get"]>["data"][number];

/** One sender on Settings > Notifications. Security is locked on; a plugin carries its name and title. */
export type NotificationSource = Answer<Api["me"]["notification-settings"]["get"]>["data"][number];

/** A change to one sender: the fields given are set. */
export type NotificationSourceChange = { readonly source: string; readonly show?: boolean; readonly badge?: boolean };

/** The profile fields a member edits. */
export type ProfileField = "displayName" | "description";

/** A change to the profile: each field named is set, and an empty one removed; at least one is named. */
/** `avatar`: a picture draft to show as the avatar, or null to go back to the generated one. */
export type ProfileEdit = { readonly [F in ProfileField]?: string } & { readonly avatar?: string | null };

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
export type LegalVersions = { readonly terms: string; readonly privacy: string };

/** A plugin Core offers, and what the member installed and granted (absent: not installed). */
export type Plugin = Answer<Api["me"]["plugins"]["get"]>["data"][number];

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

/** The member's limits as a new member, and the ways to lift them early. */
export type Trust = Answer<Api["me"]["trust"]["get"]>;

type OwnStyle = Answer<Api["me"]["style"]["get"]>;
type MemberStyle = Omit<OwnStyle, "cid">;
type PictureHeld = Answer<Api["me"]["pictures"][":file"]["delete"], 202>;
type CommunityStanding = Omit<Answer<Api["me"]["communities"][":actor"]["get"]>, "did">;
type Relation = Answer<Api["users"][":actor"][":kind"]["put"]>["state"];
type PasskeyRegistration = Answer<Api["me"]["passkey-registrations"]["post"], 201>;
type Passkey = Answer<Api["me"]["passkeys"]["post"], 201>;
type PluginOutcome = Answer<Api["me"]["plugins"][":name"]["invoke"]["post"]>;
type LinkPreview = Answer<Api["me"]["link-previews"]["post"]>;

export type AccountWrites = {
  /** Records the member's answer; `url` returns their browser to the agent. */
  agentConsent(
    token: string,
    deadline: AbortSignal,
    oauthQuery: string,
    accept: boolean,
  ): Promise<{ ok: true; url: string } | Refusal>;
  /** Cuts one agent off at once: its consent and every token it holds. */
  disconnectAgent(token: string, clientId: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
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
  /** Records that the member agreed to these versions now. */
  acceptLegal(token: string, versions: LegalVersions, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Asks the member's sign-in server again, now, whether their email is confirmed. */
  checkEmail(token: string, deadline: AbortSignal): Promise<{ ok: true; email: EmailStatus } | Refusal>;
  /** `cid` is the version the edit was chosen over: a profile changed since is `profile.conflict`. */
  editProfile(
    token: string,
    edit: ProfileEdit & Pick<OwnProfile, "cid">,
    deadline: AbortSignal,
  ): Promise<{ ok: true; profile: OwnProfile } | Refusal>;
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
  /** Sets the preferences given and keeps the rest; answers them all as stored. */
  setPreferences(
    token: string,
    edit: PreferencesEdit,
    deadline: AbortSignal,
  ): Promise<{ ok: true; preferences: Preferences } | Refusal>;
  /**
   * Sets the fields given and keeps the other; answers the look as saved. `cid` is the version the edit was chosen over:
   * a look changed since is `style.conflict`.
   */
  setStyle(
    token: string,
    edit: Partial<MemberStyle> & Pick<OwnStyle, "cid">,
    deadline: AbortSignal,
  ): Promise<{ ok: true; style: OwnStyle } | Refusal>;
  /** Blocks or mutes `did` (`on: true`), or lifts it. */
  setSafety(
    token: string,
    did: string,
    which: "block" | "mute",
    on: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true; on: boolean } | Refusal>;
  /** Bookmarks a page or card (its at:// address); saving it again keeps the first. */
  addBookmark(token: string, subject: string, deadline: AbortSignal): Promise<{ ok: true; key: string } | Refusal>;
  removeBookmark(token: string, key: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** What an article's https page says about itself, read once by backend; the picture comes as its bytes. */
  linkPreview(token: string, uri: string, deadline: AbortSignal): Promise<{ ok: true; preview: LinkPreview } | Refusal>;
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
  /**
   * Makes the member's picture draft (POST /me/images) a community's avatar, or takes its avatar away (null), for a
   * member whose roles let them change its settings.
   */
  setCommunityAvatar(
    token: string,
    actor: string,
    draft: string | null,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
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
  /** Where the member stands with a community; `join` asks to join it first, `leave` leaves it or withdraws the ask. */
  communityStanding(
    token: string,
    actor: string,
    change: "read" | "join",
    deadline: AbortSignal,
  ): Promise<{ ok: true; standing: CommunityStanding } | Refusal>;
  leaveCommunity(token: string, actor: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Lets someone who asked to join a community in, or turns them down, for a member whose roles admit people. */
  answerJoinRequest(
    token: string,
    actor: string,
    requester: string,
    admit: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** Saves a community tab as `saveDocuments` saves the member's own page, written as the group. */
  saveCommunityTab(
    token: string,
    actor: string,
    tab: CommunityTab,
    documents: readonly DocumentDraft[],
    deadline: AbortSignal,
  ): Promise<{ ok: true; save: DocumentSave } | Refusal>;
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
  /** Follows `did` or asks them to be friends (`ask: true`), or withdraws or ends it. */
  relate(
    token: string,
    did: string,
    kind: "follow" | "friend",
    ask: boolean,
    deadline: AbortSignal,
  ): Promise<{ ok: true; state: Relation } | Refusal>;
  /** Adds `did` to who the member picked (`on: true`), or takes it off; anyone on the network. */
  setChosen(token: string, did: string, on: boolean, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Approves or denies one friend request. */
  answer(token: string, did: string, approved: boolean, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Replaces them; a refused text names its `field`. */
  setSearchChoices(
    token: string,
    choices: SearchChoices,
    deadline: AbortSignal,
  ): Promise<{ ok: true; choices: SearchChoices } | Refusal>;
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
  /** Installs a plugin, or changes its grants, to exactly `operations`, consenting to `author`, the DID the member saw. */
  installPlugin(
    token: string,
    name: string,
    operations: readonly string[],
    author: string,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  removePlugin(token: string, name: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  invokePlugin(
    token: string,
    name: string,
    input: unknown,
    deadline: AbortSignal,
  ): Promise<{ ok: true; outcome: PluginOutcome } | Refusal>;
  savePluginSettings(
    token: string,
    name: string,
    values: Readonly<Record<string, boolean | string>>,
    deadline: AbortSignal,
  ): Promise<{ ok: true } | Refusal>;
  /** Signs out another of the member's browsers; this one signs out with `signOut` instead. */
  endDevice(token: string, id: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Signs out every other browser and, for now, disconnects every agent; needs a confirmation in the last five minutes. */
  endOtherDevices(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /**
   * Deletes the member's unset.sh account and everything unset.sh keeps about them; their AT Protocol account stays on
   * their sign-in server. Refused with `account.sign_in_again` when the sign-in is more than a day old.
   */
  /** With `records`, every record unset wrote on the member's PDS goes first; if that fails, nothing is deleted. */
  deleteAccount(token: string, deadline: AbortSignal, records: boolean): Promise<{ ok: true } | Refusal>;
  /**
   * Asks to delete the account without a confirmation, for a member who cannot use theirs. Refused with
   * `account.request_sign_in_again` past ten minutes from sign-in, and `account.not_needed` when they can delete now.
   */
  requestDeletion(token: string, deadline: AbortSignal): Promise<{ ok: true; request: DeletionRequest } | Refusal>;
  /** Cancels the pending deletion request; `account.no_request` when none is pending. */
  cancelDeletion(token: string, deadline: AbortSignal): Promise<{ ok: true } | Refusal>;
  /** Marks the inbox seen up to `upTo`. An id this browser may not see marks nothing. */
  markNotificationsSeen(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
  /** Deletes the named entries this browser may see. */
  dismissNotifications(token: string, deadline: AbortSignal, ids: readonly string[]): Promise<{ ok: true } | Refusal>;
  /** Deletes every visible entry sent no later than `upTo`. */
  dismissNotificationsUpTo(token: string, deadline: AbortSignal, upTo: string): Promise<{ ok: true } | Refusal>;
  /** Sets the given senders' choices and keeps the rest. */
  setNotificationSettings(
    token: string,
    deadline: AbortSignal,
    changes: readonly NotificationSourceChange[],
  ): Promise<{ ok: true; sources: readonly NotificationSource[] } | Refusal>;
};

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
export type PeopleOrder = "updated" | "joined";

/** How people join a community: at once, by asking an admin, or by invitation only. */
export type JoinPolicy = NonNullable<Answer<Api["me"]["communities"][":actor"]["get"]>["joinPolicy"]>;

/** What a community shows people asking to join: its rules, and the questions they answer. */
export type JoinForm = Answer<Api["communities"][":actor"]["join-form"]["get"]>;

/** A request to delete the account without a confirmation: made, usable from, and lapsing at (ISO times). */
export type DeletionRequest = NonNullable<DeletionState["request"]>;

export type DeletionState = Answer<Api["me"]["account"]["deletion-request"]["get"]>;
