// A browser's chat sign-in and Log out on unset.cc (Undefined6799/unset ADRs 0093 decision 4 and 0095 decisions 4 and
// 5). Redeem checks, in order: the ticket's signature, audience and time (the API's key), that this browser holds the
// hop's one-time value the ticket names, and that its jti is new, which the door records before anything else
// happens. Then chat-admin mints a session on this browser's device for the member: the same device when the browser
// already holds one for them, else a new device and lock key the door draws. Log out revokes the session first and
// forgets the row, its lock key with it, only then, so a failure leaves the row for another try.
import { timingSafeEqual } from "node:crypto";
import { EnvelopeError, type KeyMap, verifyEnvelope } from "@unset-sh/chat-envelope";

export const TICKET_AUDIENCE = "chat-door";
const API_KID = "api";

const DID = /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})$/;
export const LOCALPART = /^[a-z0-9]{24}$/;
/** The door's one-time value and the API's session reference: 32 bytes, base64url. */
export const VALUE_43 = /^[A-Za-z0-9_-]{43}$/;
/** A Matrix device id the door draws: letters and digits only, as MAS scopes require (chat-admin commands.ts). */
export const DEVICE_ID = /^[A-Z0-9]{16}$/;
const DEVICE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** The claims the door reads from a ticket the API signed (apps/api domains/chat/ticket.ts). */
export type Ticket = {
  readonly jti: string;
  readonly exp: number;
  readonly did: string;
  readonly localpart: string;
  readonly sessionRef: string;
  readonly state: string;
};

/** One member signed in on one browser. `lockKey` is the 32 raw bytes; the store seals it. */
export type BrowserRow = {
  readonly id: string;
  readonly browserHash: Uint8Array;
  readonly did: string;
  readonly localpart: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly lockKey: Uint8Array;
};

export type Browsers = {
  find(browserHash: Uint8Array, did: string): Promise<BrowserRow | null>;
  /** The row holding `deviceId` on this browser only: a device is never found through another browser. */
  findDevice(browserHash: Uint8Array, deviceId: string): Promise<BrowserRow | null>;
  /** "taken" when the browser already holds a row for the member (a concurrent first sign-in won). */
  add(row: BrowserRow, sessionRef: string): Promise<"added" | "taken">;
  /** Moves the row to its new session; false when the row is gone. */
  renew(row: BrowserRow, sessionId: string, sessionRef: string): Promise<boolean>;
  remove(row: BrowserRow): Promise<void>;
  /** Every row an unset.sh session signed in (its one-way reference), on any browser. */
  findSession(sessionRef: string): Promise<BrowserRow[]>;
  /** Records a ticket's jti until `exp`; false when it was redeemed before. */
  burn(jti: string, exp: number): Promise<boolean>;
};

export type Minted = { readonly token: string; readonly sessionId: string; readonly expiresAt: string };
/** chat-admin's mint_session and revoke_session, signed with the door's key. */
export type ChatAdmin = {
  mint(localpart: string, deviceId: string): Promise<Minted | "refused" | "unavailable">;
  revoke(localpart: string, sessionId: string): Promise<boolean>;
};

export type DoorPorts = {
  readonly browsers: Browsers;
  readonly chatAdmin: ChatAdmin;
  readonly random: (bytes: number) => Uint8Array;
};

/** The ticket's claims once the API's signature, the audience and the 60 s life hold, and every claim has its form. */
export async function readTicket(apiKeys: KeyMap, token: string, now: Date): Promise<Ticket | null> {
  let body;
  try {
    body = await verifyEnvelope(apiKeys, token, TICKET_AUDIENCE, now);
  } catch (error) {
    if (error instanceof EnvelopeError) return null;
    throw error;
  }
  const { kid, jti, exp, did, localpart, sessionRef, state } = body;
  const formed =
    kid === API_KID &&
    typeof did === "string" &&
    DID.test(did) &&
    typeof localpart === "string" &&
    LOCALPART.test(localpart) &&
    typeof sessionRef === "string" &&
    VALUE_43.test(sessionRef) &&
    typeof state === "string" &&
    VALUE_43.test(state);
  return formed ? { jti, exp, did, localpart, sessionRef, state } : null;
}

/** A fresh device id: 16 of A-Z0-9 by rejection sampling, about 82 bits, so no two rows ever draw the same. */
export function newDeviceId(random: (bytes: number) => Uint8Array): string {
  let out = "";
  while (out.length < 16) {
    for (const byte of random(32)) if (byte < 252 && out.length < 16) out += DEVICE_ALPHABET[byte % 36];
  }
  return out;
}

export type RedeemOutcome =
  | { readonly kind: "signed_in"; readonly row: BrowserRow; readonly minted: Minted; readonly newDevice: boolean }
  | { readonly kind: "refused" | "busy" | "unavailable" };

const sameValue = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function redeem(
  ports: DoorPorts,
  request: { readonly ticket: Ticket | null; readonly state: string | null; readonly browserHash: Uint8Array },
): Promise<RedeemOutcome> {
  const { ticket, state, browserHash } = request;
  if (ticket === null || state === null || !sameValue(state, ticket.state)) return { kind: "refused" };
  if (!(await ports.browsers.burn(ticket.jti, ticket.exp))) return { kind: "refused" };
  const existing = await ports.browsers.find(browserHash, ticket.did);
  if (existing !== null && existing.localpart !== ticket.localpart) return { kind: "refused" };
  const deviceId = existing?.deviceId ?? newDeviceId(ports.random);
  const minted = await ports.chatAdmin.mint(ticket.localpart, deviceId);
  if (minted === "refused" || minted === "unavailable") return { kind: minted };
  if (existing !== null) {
    if (!(await ports.browsers.renew(existing, minted.sessionId, ticket.sessionRef))) {
      await ports.chatAdmin.revoke(ticket.localpart, minted.sessionId);
      return { kind: "busy" };
    }
    // The new session holds the device, so ending the old one leaves the device and its keys.
    // shortcut: a failed revoke leaves the old session to its own expiry (CHAT_SESSION_TTL_SECONDS); retry it from a
    // queue if that window matters.
    await ports.chatAdmin.revoke(existing.localpart, existing.sessionId);
    return { kind: "signed_in", row: { ...existing, sessionId: minted.sessionId }, minted, newDevice: false };
  }
  const row: BrowserRow = {
    id: crypto.randomUUID(),
    browserHash,
    did: ticket.did,
    localpart: ticket.localpart,
    deviceId,
    sessionId: minted.sessionId,
    lockKey: ports.random(32),
  };
  if ((await ports.browsers.add(row, ticket.sessionRef)) === "taken") {
    await ports.chatAdmin.revoke(ticket.localpart, minted.sessionId);
    return { kind: "busy" };
  }
  return { kind: "signed_in", row, minted, newDevice: true };
}

/** Log out of `deviceId` on this browser: the session ends first, then the row and its lock key go. */
export async function logOut(
  ports: Pick<DoorPorts, "browsers" | "chatAdmin">,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"signed_out" | "unavailable"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return "signed_out";
  if (!(await ports.chatAdmin.revoke(row.localpart, row.sessionId))) return "unavailable";
  await ports.browsers.remove(row);
  return "signed_out";
}

/**
 * unset.sh's `end_sessions` (apps/api domains/chat/session-end.ts): the API's key and audience, exactly the fields
 * aud, cmd, exp, jti, kid and sessionRef, then its jti, recorded once. A sign-in ticket never passes for one.
 */
export async function readEndSessions(
  apiKeys: KeyMap,
  browsers: Pick<Browsers, "burn">,
  token: string,
  now: Date,
): Promise<string | null> {
  let body;
  try {
    body = await verifyEnvelope(apiKeys, token, TICKET_AUDIENCE, now);
  } catch (error) {
    if (error instanceof EnvelopeError) return null;
    throw error;
  }
  const { kid, cmd, sessionRef } = body;
  const formed =
    kid === API_KID &&
    cmd === "end_sessions" &&
    Object.keys(body).sort().join() === "aud,cmd,exp,jti,kid,sessionRef" &&
    typeof sessionRef === "string" &&
    VALUE_43.test(sessionRef);
  return formed && (await browsers.burn(body.jti, body.exp)) ? sessionRef : null;
}

/**
 * Ends every chat device one unset.sh session signed in, as Log out does for each: the session ends first, then the
 * row and its lock key go. `unavailable` when chat-admin refused one; the rows it ended are gone, and the API retries.
 */
export async function endSessions(
  ports: Pick<DoorPorts, "browsers" | "chatAdmin">,
  sessionRef: string,
): Promise<"ended" | "unavailable"> {
  let outcome: "ended" | "unavailable" = "ended";
  for (const row of await ports.browsers.findSession(sessionRef)) {
    if (!(await ports.chatAdmin.revoke(row.localpart, row.sessionId))) {
      outcome = "unavailable";
      continue;
    }
    await ports.browsers.remove(row);
  }
  return outcome;
}
