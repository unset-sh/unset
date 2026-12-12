// The page's calls to its own door (apps/chat-door src/routes.ts): same-origin POSTs, uncached, never redirected. The
// door's answers become our own outcomes; nothing it says is shown as is. Only the ticket, the device id, a DID or
// chat id, and a report's reason and the text the member chose are ever sent; the token and lock key come back once,
// at redeem, and stay in this page's memory.
import type { ChatSession, ErrorCode } from "./chat.ts";
import type { ChatReport, Partner, ReportOutcome } from "./conversations.ts";
import { fromBase64url, type PasskeyAnswer, toBase64url } from "./passkey-unlock.ts";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Answer = { readonly status: number; readonly body: Record<string, unknown> } | null;

/** How long any door call may take. */
export const DOOR_DEADLINE_MS = 10_000;

async function post(
  fetchFn: Fetch,
  path: string,
  body: unknown,
  keepalive = false,
  deadline = DOOR_DEADLINE_MS,
): Promise<Answer> {
  try {
    const response = await fetchFn(path, {
      method: "POST",
      keepalive,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(deadline),
    });
    const json: unknown = await response.json();
    return { status: response.status, body: typeof json === "object" && json !== null ? { ...json } : {} };
  } catch {
    return null;
  }
}

export type Redeemed =
  | {
      readonly kind: "signed_in";
      readonly session: ChatSession;
      readonly returnTo: string;
      /** The challenge this browser may add a chat passkey with, and the asserted passkey's wrapped recovery key. */
      readonly passkey: { readonly challenge: Uint8Array; readonly wrappedKey: string | null };
      /** The door's envelope around the hop's second ticket, for "Start setup again"'s cross-signing reset. */
      readonly resetEnvelope: string | null;
      /** The door's envelope around the lost hop's erase-key ticket, for `org.unset.force_reset`. */
      readonly forceResetEnvelope: string | null;
    }
  | { readonly kind: "refused"; readonly code: ErrorCode };

const USER_ID = /^@[a-z0-9]{24}:[a-z0-9.-]+$/;
const DEVICE_ID = /^[A-Z0-9]{16}$/;
const RETURN_TO = /^\/(?![/\\])/;

/**
 * POST /sign-in/redeem (with `?dock` for the box): the session the door minted, or a fixed refusal. A ticket whose
 * gate is `door` goes with `assertion`, a chat passkey's answer over its challenge; a reset hop's second ticket with
 * `reset`, a lost hop's with `forceReset`.
 */
export async function redeem(
  fetchFn: Fetch,
  ticket: string,
  dock: boolean,
  assertion?: PasskeyAnswer["response"],
  reset?: string | null,
  forceReset?: string | null,
): Promise<Redeemed> {
  const path = dock ? "/sign-in/redeem?dock" : "/sign-in/redeem";
  const answer = await post(fetchFn, path, {
    ticket,
    ...(assertion === undefined ? {} : { assertion }),
    ...(reset == null ? {} : { reset }),
    ...(forceReset == null ? {} : { forceReset }),
  });
  if (answer?.status === 401 && answer.body.code === "passkey_refused")
    return { kind: "refused", code: "passkey_refused" };
  if (answer?.status === 401) return { kind: "refused", code: "ticket_refused" };
  if (answer?.status === 409) return { kind: "refused", code: "busy" };
  if (answer?.status === 429) return { kind: "refused", code: "rate_limited" };
  const {
    token,
    userId,
    deviceId,
    lockKey,
    expiresAt,
    newDevice,
    returnTo,
    passkeyChallenge,
    wrappedKey,
    resetEnvelope,
    forceResetEnvelope,
  } = answer?.body ?? {};
  const expiresAtMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  const storageKey = typeof lockKey === "string" ? fromBase64url(lockKey) : null;
  const challenge = typeof passkeyChallenge === "string" ? fromBase64url(passkeyChallenge) : null;
  if (
    answer?.status !== 200 ||
    typeof token !== "string" ||
    token === "" ||
    typeof userId !== "string" ||
    !USER_ID.test(userId) ||
    typeof deviceId !== "string" ||
    !DEVICE_ID.test(deviceId) ||
    Number.isNaN(expiresAtMs) ||
    storageKey?.length !== 32 ||
    typeof newDevice !== "boolean" ||
    typeof returnTo !== "string" ||
    !RETURN_TO.test(returnTo) ||
    challenge?.length !== 32 ||
    (wrappedKey !== null && typeof wrappedKey !== "string")
  ) {
    return { kind: "refused", code: "unavailable" };
  }
  return {
    kind: "signed_in",
    returnTo,
    session: { accessToken: token, userId, deviceId, expiresAtMs, storageKey, newDevice },
    passkey: { challenge, wrappedKey },
    resetEnvelope: typeof resetEnvelope === "string" && resetEnvelope !== "" ? resetEnvelope : null,
    forceResetEnvelope: typeof forceResetEnvelope === "string" && forceResetEnvelope !== "" ? forceResetEnvelope : null,
  };
}

/** The member's passkeys for a door-gated ticket: the door's own, and their unset.sh ones with the PRF salt for them. */
export type SignInPasskeys = {
  readonly credentials: readonly string[];
  readonly web: {
    readonly credentials: readonly string[];
    readonly salt: Uint8Array;
  } | null;
};

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

/**
 * POST /sign-in/passkeys: the member's passkeys for a door-gated ticket, which it does not spend, so the prompt offers
 * only those; none when the door does not answer, and then the prompt offers any.
 */
export async function signInPasskeys(fetchFn: Fetch, ticket: string): Promise<SignInPasskeys> {
  const body = (await post(fetchFn, "/sign-in/passkeys", { ticket }))?.body;
  const web = body?.web as { credentials?: unknown; salt?: unknown } | null | undefined;
  const salt = typeof web?.salt === "string" ? fromBase64url(web.salt) : null;
  const webIds = ids(web?.credentials);
  return {
    credentials: ids(body?.credentials),
    web: salt?.length === 32 && webIds.length > 0 ? { credentials: webIds, salt } : null,
  };
}

/** POST /passkeys/salt: the member's PRF salt for their unset.sh passkey, while the sign-in's challenge lasts. */
export async function webPasskeySalt(fetchFn: Fetch, deviceId: string): Promise<Uint8Array | null> {
  const salt = (await post(fetchFn, "/passkeys/salt", { deviceId }))?.body.salt;
  const bytes = typeof salt === "string" ? fromBase64url(salt) : null;
  return bytes?.length === 32 ? bytes : null;
}

/** POST /passkeys/link: keeps the member's unset.sh passkey as a way to unlock, with the key wrapped for it. */
export async function linkWebPasskey(
  fetchFn: Fetch,
  deviceId: string,
  assertion: PasskeyAnswer["response"],
  wrappedKey: string,
): Promise<"added" | "sign_in_again" | "failed"> {
  const answer = await post(fetchFn, "/passkeys/link", {
    deviceId,
    assertion,
    wrappedKey,
  });
  if (answer?.status === 200 && answer.body.added === true) return "added";
  return answer?.status === 403 ? "sign_in_again" : "failed";
}

/** POST /passkeys: keeps a new chat passkey and its wrapped key; `sign_in_again` once the sign-in's challenge ran out. */
export async function keepPasskey(
  fetchFn: Fetch,
  deviceId: string,
  response: PasskeyAnswer["response"],
  wrappedKey: string | null,
): Promise<"added" | "sign_in_again" | "failed"> {
  const answer = await post(fetchFn, "/passkeys", { deviceId, response, wrappedKey });
  if (answer?.status === 200 && answer.body.added === true) return "added";
  return answer?.status === 403 ? "sign_in_again" : "failed";
}

/** POST /passkeys/forget: every chat passkey of the account goes, after a new recovery key made their copies stale. */
export async function forgetPasskeys(fetchFn: Fetch, deviceId: string): Promise<boolean> {
  return (await post(fetchFn, "/passkeys/forget", { deviceId }))?.body.forgotten === true;
}

/** The member's retired passkeys and a challenge for them: the door's own, and their unset.sh ones with the salt. */
export type RetiredPasskeys = {
  readonly challenge: Uint8Array;
  readonly door: readonly string[];
  readonly web: { readonly credentials: readonly string[]; readonly salt: Uint8Array } | null;
};

/** POST /passkeys/retired: the passkeys a reset retired, which still open old keys; null when none or no answer. */
export async function retiredPasskeys(fetchFn: Fetch, deviceId: string): Promise<RetiredPasskeys | null> {
  const body = (await post(fetchFn, "/passkeys/retired", { deviceId }))?.body;
  const challenge = typeof body?.challenge === "string" ? fromBase64url(body.challenge) : null;
  if (challenge?.length !== 32 || !Array.isArray(body?.credentials)) return null;
  const listed = (body.credentials as unknown[]).flatMap((entry) => {
    const { id, rp } = (entry ?? {}) as { id?: unknown; rp?: unknown };
    return typeof id === "string" && (rp === "door" || rp === "web") ? [{ id, rp }] : [];
  });
  const salt = typeof body.salt === "string" ? fromBase64url(body.salt) : null;
  const webIds = listed.filter((entry) => entry.rp === "web").map((entry) => entry.id);
  return {
    challenge,
    door: listed.filter((entry) => entry.rp === "door").map((entry) => entry.id),
    web: salt?.length === 32 && webIds.length > 0 ? { credentials: webIds, salt } : null,
  };
}

/** POST /passkeys/retired/open: the old wrapped keys of the retired passkey that answered; null when refused. */
export async function openRetiredPasskey(
  fetchFn: Fetch,
  deviceId: string,
  assertion: PasskeyAnswer["response"],
): Promise<string[] | null> {
  const keys = (await post(fetchFn, "/passkeys/retired/open", { deviceId, assertion }))?.body.wrappedKeys;
  return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : null;
}

/** POST /sign-in/dock: the box's one-time value, which the door also keeps in the box's partitioned cookie. */
export async function dockState(fetchFn: Fetch): Promise<string | null> {
  const state = (await post(fetchFn, "/sign-in/dock", {}))?.body.state;
  return typeof state === "string" && /^[A-Za-z0-9_-]{43}$/.test(state) ? state : null;
}

export type ClaimOutcome = "claimed" | "elsewhere" | "unavailable";

/**
 * POST /setup/claim: this browser alone runs the account's recovery-key setup, for two minutes the
 * page renews; `takeOver` ("Set up here instead") takes it from another browser.
 */
export async function claimSetup(fetchFn: Fetch, deviceId: string, takeOver = false): Promise<ClaimOutcome> {
  const answer = await post(fetchFn, "/setup/claim", takeOver ? { deviceId, takeOver } : { deviceId });
  if (answer?.status === 200 && answer.body.claimed === true) return "claimed";
  return answer?.status === 409 ? "elsewhere" : "unavailable";
}

/** POST /setup/release: the claim ends; `saved` once the vault is written, and the door then reports the key saved. */
export async function releaseSetup(fetchFn: Fetch, deviceId: string, saved: boolean): Promise<void> {
  await post(fetchFn, "/setup/release", saved ? { deviceId, saved } : { deviceId });
}

/**
 * The same release as the page goes (`pagehide`): a `keepalive` fetch outlives the page, and is the page's own POST,
 * Origin and the strict browser cookie included. (A JSON `sendBeacon` may throw in Chromium.)
 */
export const releaseOnHide = (fetchFn: Fetch, deviceId: string): void =>
  void post(fetchFn, "/setup/release", { deviceId }, true);

/** POST /vault/archive: the module appends the current vault to the archive; true once it has (or there was none). */
export async function archiveVault(fetchFn: Fetch, deviceId: string): Promise<boolean> {
  return (await post(fetchFn, "/vault/archive", { deviceId }))?.body.archived === true;
}

/** POST /media/delete: a file this member sent goes from the server; true once it has (or was already gone). */
export async function deleteMedia(fetchFn: Fetch, deviceId: string, mediaId: string): Promise<boolean> {
  return (await post(fetchFn, "/media/delete", { deviceId, mediaId }))?.body.deleted === true;
}

/** POST /setup/interrupted: this account's setup stopped half-way where no browser can finish it. */
export async function setupInterrupted(fetchFn: Fetch, deviceId: string): Promise<void> {
  await post(fetchFn, "/setup/interrupted", { deviceId });
}

/** POST /log-out: true once the door has ended this device and deleted its lock key. */
export async function logOutDevice(fetchFn: Fetch, deviceId: string): Promise<boolean> {
  const answer = await post(fetchFn, "/log-out", { deviceId });
  return answer?.status === 200 && answer.body.signedOut === true;
}

/** Where the homeserver sends this device's count: the door's key for it and its internal notify address. */
export type PushTarget = { readonly pushkey: string; readonly url: string };

export async function pushKey(fetchFn: Fetch, deviceId: string): Promise<PushTarget | null> {
  const { pushkey, url } = (await post(fetchFn, "/push/key", { deviceId }))?.body ?? {};
  if (typeof pushkey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(pushkey)) return null;
  return typeof url === "string" && /^https?:\/\/[^/]+\/_matrix\/push\/v1\/notify$/.test(url) ? { pushkey, url } : null;
}

/**
 * POST /chat-id: the chat id behind a profile's Message link; "rate_limited" when this browser asked too often;
 * "new_member_limit" while the member is new and the other person does not follow them; null for a member the door
 * does not answer for.
 */
export async function chatIdFor(fetchFn: Fetch, deviceId: string, did: string): Promise<string | null> {
  const answer = await post(fetchFn, "/chat-id", { deviceId, did });
  if (answer?.status === 429) return "rate_limited";
  if (answer?.status === 403 && answer.body.code === "new_member_limit") return "new_member_limit";
  const chatId = answer?.body.chatId;
  if (typeof chatId !== "string" || !USER_ID.test(chatId)) return null;
  if (answer?.body.friend === true) friends.add(chatId);
  return chatId;
}

const friends = new Set<string>();
/** Whether the last lookup of `chatId` said a request to them is accepted at once (friends both ways). */
export const isFriend = (chatId: string): boolean => friends.has(chatId);

/** A handle as atproto writes one (https://atproto.com/specs/handle), or undefined. */
const shownHandle = (raw: unknown): string | undefined =>
  typeof raw === "string" &&
  raw.length <= 253 &&
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(raw)
    ? raw.toLowerCase()
    : undefined;

/** A reset time as the door gives it: an ISO time, not in the future. */
const resetOf = (value: unknown): { keyResetAt?: number } => {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) || at > Date.now() ? {} : { keyResetAt: at };
};

/**
 * POST /chat-name, asked once per chat id while the page is open: a partner's public name, cleaned, or null. A 429 is
 * not kept, so the name is asked again the next time it is shown.
 */
export function publicNames(fetchFn: Fetch, deviceId: string): (chatId: string) => Promise<Partner | null> {
  const asked = new Map<string, Promise<Partner | null>>();
  return (chatId) => {
    let answer = asked.get(chatId);
    if (answer === undefined) {
      answer = post(fetchFn, "/chat-name", { deviceId, chatId }).then((a) => {
        if (a?.status === 429) asked.delete(chatId);
        const name = shownName(a?.body.name);
        if (name === null) return null;
        const handle = shownHandle(a?.body.handle);
        return {
          name,
          ...(handle === undefined ? {} : { handle }),
          official: a?.body.official === true,
          ...(a?.body.newMember === true ? { newMember: true } : {}),
          ...resetOf(a?.body.keyResetAt),
        };
      });
      asked.set(chatId, answer);
    }
    return answer;
  };
}

/** POST /block: blocks the chat partner across unset, as from their profile; true once the API made the block. */
export async function blockPartner(fetchFn: Fetch, deviceId: string, chatId: string): Promise<boolean> {
  return (await post(fetchFn, "/block", { deviceId, chatId }))?.body.done === true;
}

/** POST /report: the reason and the text this browser decrypted, to unset's moderators. */
export async function reportPartner(
  fetchFn: Fetch,
  deviceId: string,
  chatId: string,
  report: ChatReport,
): Promise<ReportOutcome> {
  const answer = await post(fetchFn, "/report", { deviceId, chatId, ...report });
  if (answer?.status === 429) return "rate_limited";
  return answer?.body.done === true ? "reported" : "failed";
}

/** How long a copy may take to reach or come back from the member's own PDS, through the door and the API. */
const SPACE_COPY_DEADLINE_MS = 60_000;

/** What the door says of the member's key copy: whether this session may write one, and the last one's time and keys. */
export type SpaceCopyStatus = {
  readonly writable: boolean;
  readonly savedAt: number | null;
  readonly keyCount: number | null;
};

/**
 * POST /space-copy/status: whether the member's PDS keeps their encrypted key copy (it has spaces and the grant
 * reaches them), whether this session may write one, and when the last one was made with how many keys; null when it
 * keeps none, or nobody answered.
 */
export async function spaceCopyStatus(fetchFn: Fetch, deviceId: string): Promise<SpaceCopyStatus | null> {
  const body = (await post(fetchFn, "/space-copy/status", { deviceId }))?.body;
  if (body?.available !== true) return null;
  const savedAt = typeof body.savedAt === "string" ? Date.parse(body.savedAt) : Number.NaN;
  return {
    writable: body.writable === true,
    // The time comes from the member's PDS: one in the future would stop every copy, so it counts as now.
    savedAt: Number.isNaN(savedAt) ? null : Math.min(savedAt, Date.now()),
    keyCount: Number.isSafeInteger(body.keyCount) ? (body.keyCount as number) : null,
  };
}

/** POST /space-copy: the encrypted copy into the member's space, replacing the last; true once written. */
export async function saveSpaceCopy(
  fetchFn: Fetch,
  deviceId: string,
  file: Uint8Array,
  keyCount: number,
): Promise<boolean> {
  // The device rides in the query: the door checks it before it reads this body.
  const path = `/space-copy?${new URLSearchParams({ deviceId })}`;
  const answer = await post(fetchFn, path, { file: toBase64url(file), keyCount }, false, SPACE_COPY_DEADLINE_MS);
  return answer?.body.saved === true;
}

/** POST /space-copy/read: the copy the member's space holds, or null with none or no answer. */
export async function readSpaceCopy(fetchFn: Fetch, deviceId: string): Promise<Uint8Array | null> {
  const file = (await post(fetchFn, "/space-copy/read", { deviceId }, false, SPACE_COPY_DEADLINE_MS))?.body.file;
  return typeof file === "string" ? fromBase64url(file) : null;
}

/** sh.unset.profile `displayName` maxGraphemes. */
const MAX_GRAPHEMES = 64;
/** The bidi controls (UAX #9) and every control character but tab, newline and return, which fold as spaces. */
const HIDDEN = /[؜‎‏‪-‮⁦-⁩]|(?![\t\n\r])\p{Cc}/gu;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `raw` as it may be shown: no bidi or control characters, spaces folded, cut to 64 graphemes; null when empty. */
export function shownName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw
    .replace(HIDDEN, "")
    .replace(/[\s\p{Zs}]+/gu, " ")
    .trim();
  if (clean === "") return null;
  const parts = Array.from(graphemes.segment(clean), (s) => s.segment);
  return parts.length <= MAX_GRAPHEMES
    ? clean
    : `${parts
        .slice(0, MAX_GRAPHEMES - 1)
        .join("")
        .trimEnd()}…`;
}
