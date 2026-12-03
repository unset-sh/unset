// A browser's chat sign-in and Log out on unset.cc (Undefined6799/unset ADRs 0093 decision 4 and 0095 decisions 4 and
// 5). Redeem checks, in order: the ticket's signature, audience and time (the API's key), that this browser holds the
// hop's one-time value the ticket names, and that its jti is new, which the door records before anything else
// happens. Then the homeserver signs this browser's device in for the member the ticket names: the door forwards the
// ticket itself inside its own envelope, and Synapse's ticket login (apps/chat-server-policy) checks both and burns the
// ticket again, so the door cannot name the member. The same device when the browser already holds one for them, so
// its keys and the browser's store still open after a session ended; else a new device and lock key the door draws.
// Log out has the API end the device first (only the API's ticket can sign in to end it) and forgets the row, its lock
// key with it, only then, so a failure leaves the row for another try. The door holds a token only within the call
// that minted it. A ticket whose gate is `door` also needs an assertion of one of the member's unset.cc chat passkeys
// (domain/passkey.ts) before its jti is burnt: that assertion is then the sign-in's gate, in place of the unset.sh
// step-up the API skipped. Every sign-in draws the challenge the browser may add a passkey with.
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { timingSafeEqual } from "node:crypto";
import {
  DID,
  EnvelopeError,
  type KeyMap,
  LOCALPART,
  type Ticket,
  TICKET_AUDIENCE,
  VALUE_43,
  verifyEnvelope,
} from "@unset-sh/chat-envelope";
import { type PasskeyPorts, REGISTER_S, verifySignIn } from "./passkey.ts";

const API_KID = "api";
/** A Matrix device id the door draws: 16 upper-case letters and digits. */
export const DEVICE_ID = /^[A-Z0-9]{16}$/;
const DEVICE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/**
 * door.browser.session_id is now only renew's compare-and-set token: a sign-in moves the row only from the sign-in it
 * read. The column held MAS session ids, and its CHECK still wants their form (26 of Crockford's base 32), so the
 * token is drawn in it: 130 random bits, enough for a token that only has to differ. Dropping the form would be a
 * migration that changes nothing the door does.
 */
const SIGN_IN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** One member signed in on one browser. `lockKey` is the 32 raw bytes; the store seals it. */
export type BrowserRow = {
  readonly id: string;
  readonly browserHash: Uint8Array;
  readonly did: string;
  readonly localpart: string;
  readonly deviceId: string;
  /** This sign-in's id (newSignInId): a renew moves the row only from the sign-in it read. */
  readonly sessionId: string;
  /** The ticket's one-way reference to the unset.sh session that signed it in; the API's lookups check it. */
  readonly sessionRef: string;
  readonly lockKey: Uint8Array;
};

export type Browsers = {
  find(browserHash: Uint8Array, did: string): Promise<BrowserRow | null>;
  /** The row holding `deviceId` on this browser only: a device is never found through another browser. */
  findDevice(browserHash: Uint8Array, deviceId: string): Promise<BrowserRow | null>;
  /** "taken" when the browser already holds a row for the member (a concurrent first sign-in won). */
  add(row: BrowserRow): Promise<"added" | "taken">;
  /** Moves the row to its new session; false when the row is gone. */
  renew(row: BrowserRow, sessionId: string, sessionRef: string): Promise<boolean>;
  remove(row: BrowserRow): Promise<void>;
  /** Every row an unset.sh session signed in (its one-way reference), on any browser. */
  findSession(sessionRef: string): Promise<BrowserRow[]>;
  /** Records a ticket's jti until `exp`; false when it was redeemed before. */
  burn(jti: string, exp: number): Promise<boolean>;
  /** Deletes everything kept for the member: every browser row and its lock key, setup claim, pushkey and passkey. */
  erase(localpart: string): Promise<void>;
};

export type Minted = { readonly token: string; readonly expiresAt: string };
/** The homeserver's sign-in for the door's browsers, and the end of one of their devices. */
export type ChatServer = {
  /** Signs `deviceId` in for the member `ticket` (the API's, as the browser gave it) names, who must be `localpart`. */
  logIn(ticket: string, localpart: string, deviceId: string): Promise<Minted | "refused" | "unavailable">;
  /** Ends a token this door minted and will not hand over (`/logout`, which ends its device too). */
  logOut(token: string): Promise<void>;
  /** Ends the row's device, through the API: only its ticket signs in on the homeserver for a member. */
  endDevice(row: BrowserRow): Promise<boolean>;
  /** The door's envelope around `ticket`, which the page offers as the `org.unset.reset` or `.force_reset` UIA stage. */
  envelope(ticket: string): Promise<string>;
  /** Appends the member's current vault to their archive (Synapse's archive-vault, read by the module itself). */
  archive(localpart: string): Promise<"archived" | "conflict" | "unavailable">;
  /** Whether the account `token` signs in for has no key backup and no default secret storage key: both 404. */
  vaultless(token: string, userId: string): Promise<boolean>;
};

export type DoorPorts = {
  readonly browsers: Browsers;
  readonly chat: ChatServer;
  readonly random: (bytes: number) => Uint8Array;
};

/** A fresh device id: 16 of A-Z0-9 by rejection sampling, about 82 bits, so no two rows ever draw the same. */
export function newDeviceId(random: (bytes: number) => Uint8Array): string {
  let out = "";
  while (out.length < 16) {
    for (const byte of random(32)) if (byte < 252 && out.length < 16) out += DEVICE_ALPHABET[byte % 36];
  }
  return out;
}

/** A fresh sign-in token in door.browser.session_id's form: 26 random characters of Crockford's base 32. */
export const newSignInId = (random: (bytes: number) => Uint8Array): string =>
  Array.from(random(26), (byte) => SIGN_IN_ALPHABET[byte % 32]).join("");

export type RedeemOutcome =
  | {
      readonly kind: "signed_in";
      readonly row: BrowserRow;
      readonly minted: Minted;
      readonly newDevice: boolean;
      /** The asserted passkey's wrapped recovery key, for a `door` ticket whose passkey has one. */
      readonly wrappedKey: Uint8Array | null;
      /** The challenge this browser may add a chat passkey with, for REGISTER_S. */
      readonly passkeyChallenge: Uint8Array;
    }
  | { readonly kind: "refused" | "passkey_refused" | "busy" | "unavailable" };

const sameValue = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function redeem(
  ports: DoorPorts & Pick<PasskeyPorts, "passkeys" | "rp">,
  request: {
    /** The ticket as the browser gave it, and its claims once `readTicket` passed it. */
    readonly token: string;
    readonly ticket: Ticket | null;
    readonly state: string | null;
    readonly browserHash: Uint8Array;
    /** An assertion of an unset.cc chat passkey over signInChallenge(ticket.jti); a `door` ticket needs one on a new browser. */
    readonly assertion: AuthenticationResponseJSON | null;
  },
): Promise<RedeemOutcome> {
  const { token, ticket, state, browserHash, assertion } = request;
  if (ticket === null || state === null || !sameValue(state, ticket.state)) return { kind: "refused" };
  // The gate. `passkey`: the API verified a fresh unset.sh passkey step-up. `door`: the API checked only the session,
  // and this member's chat passkey, verified here, is the gate. Either way the PRF output alone decrypts.
  let wrappedKey: Uint8Array | null = null;
  // A browser this member signed in on before is its own device and redeems without one: only a new browser is asked
  // for the passkey (Alex). Log out, unset.sh's sign-out and erasure remove the row, so after them it is asked again.
  const known =
    ticket.gate === "door" && assertion === null ? await ports.browsers.find(browserHash, ticket.did) : null;
  if (ticket.gate === "door" && known?.localpart !== ticket.localpart) {
    const passed = assertion === null ? null : await verifySignIn(ports, ticket, assertion);
    if (passed === null) return { kind: "passkey_refused" };
    wrappedKey = passed.wrappedKey;
  }
  if (!(await ports.browsers.burn(ticket.jti, ticket.exp))) return { kind: "refused" };
  const existing = await ports.browsers.find(browserHash, ticket.did);
  if (existing !== null && existing.localpart !== ticket.localpart) return { kind: "refused" };
  const deviceId = existing?.deviceId ?? newDeviceId(ports.random);
  const minted = await ports.chat.logIn(token, ticket.localpart, deviceId);
  if (minted === "refused" || minted === "unavailable") return { kind: minted };
  const sessionId = newSignInId(ports.random);
  if (existing !== null) {
    // The device stays the same: its earlier token lives on until its own session_lifetime, on this browser only.
    if (!(await ports.browsers.renew(existing, sessionId, ticket.sessionRef))) {
      // Another redeem on this browser renewed the row first and uses the device: only a device Log out removed
      // meanwhile, which this sign-in just made again, is ended.
      if ((await ports.browsers.findDevice(browserHash, deviceId)) === null) await ports.chat.logOut(minted.token);
      return { kind: "busy" };
    }
    const row = { ...existing, sessionId, sessionRef: ticket.sessionRef };
    return { kind: "signed_in", row, minted, newDevice: false, wrappedKey, passkeyChallenge: await offer(ports, row) };
  }
  const row: BrowserRow = {
    id: crypto.randomUUID(),
    browserHash,
    did: ticket.did,
    localpart: ticket.localpart,
    deviceId,
    sessionId,
    sessionRef: ticket.sessionRef,
    lockKey: ports.random(32),
  };
  if ((await ports.browsers.add(row)) === "taken") {
    await ports.chat.logOut(minted.token);
    return { kind: "busy" };
  }
  return { kind: "signed_in", row, minted, newDevice: true, wrappedKey, passkeyChallenge: await offer(ports, row) };
}

/**
 * "Start setup again" (apps/chat matrix/recovery.ts restartable): the hop brought a second ticket for the same one-time
 * value and member, gated `reset` (an unset.sh passkey assertion made for this hop), which resets the account's
 * cross-signing through user-interactive auth (deploy/services/synapse/README.md, the UIA rule). Its jti is burnt here
 * as a sign-in's is, and the account must have no key backup and no vault key, read with the token just minted (any
 * other answer, an error included, refuses); the envelope, or null.
 */
export async function resetAuth(
  ports: { readonly browsers: Pick<Browsers, "burn">; readonly chat: Pick<ChatServer, "envelope" | "vaultless"> },
  signedIn: Ticket,
  token: string,
  reset: Ticket | null,
  account: { readonly token: string; readonly userId: string },
): Promise<string | null> {
  if (
    reset === null ||
    reset.gate !== "reset" ||
    !sameValue(reset.state, signedIn.state) ||
    reset.did !== signedIn.did ||
    reset.localpart !== signedIn.localpart ||
    reset.jti === signedIn.jti
  ) {
    return null;
  }
  if (!(await ports.browsers.burn(reset.jti, reset.exp))) return null;
  return (await ports.chat.vaultless(account.token, account.userId).catch(() => false))
    ? ports.chat.envelope(token)
    : null;
}

/**
 * The door's envelope around the API's erase-key ticket for `org.unset.force_reset`, or null. The door holds no erase
 * key, so it reads the claims unverified, only to bind the ticket to the member this step-up redeem signed in.
 */
export async function forceResetAuth(
  ports: { readonly chat: Pick<ChatServer, "envelope"> },
  signedIn: Ticket,
  token: string,
): Promise<string | null> {
  if (signedIn.gate !== "passkey") return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const { aud, cmd, localpart } = (claims ?? {}) as Record<string, unknown>;
  if (aud !== "chat-server" || cmd !== "force_reset" || localpart !== signedIn.localpart) return null;
  return ports.chat.envelope(token);
}

/** The archive of the vault of the member `deviceId` on this browser signed in as; no_session without that row. */
export async function archiveVault(
  ports: Pick<DoorPorts, "browsers" | "chat">,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"archived" | "conflict" | "unavailable" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  return row === null ? "no_session" : ports.chat.archive(row.localpart);
}

async function offer(ports: Pick<DoorPorts, "random"> & Pick<PasskeyPorts, "passkeys">, row: BrowserRow) {
  const challenge = ports.random(32);
  await ports.passkeys.offer(row, challenge, REGISTER_S);
  return challenge;
}

/** Log out of `deviceId` on this browser: the device ends first, then the row and its lock key go. */
export async function logOut(
  ports: Pick<DoorPorts, "browsers" | "chat">,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"signed_out" | "unavailable"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return "signed_out";
  if (!(await ports.chat.endDevice(row))) return "unavailable";
  await ports.browsers.remove(row);
  return "signed_out";
}

/** A chat passkey's credential id, as door.passkey keeps it. */
const CREDENTIAL_ID = /^[A-Za-z0-9_-]{16,1366}$/;

/** The API's commands on the count listener, each with its own fields (the first is `value`) and their forms. */
const API_COMMANDS = {
  end_sessions: { sessionRef: VALUE_43 },
  count: { did: DID },
  erase: { localpart: LOCALPART },
  passkeys: { localpart: LOCALPART },
  forget_passkey: { localpart: LOCALPART, id: CREDENTIAL_ID },
} as const;

/**
 * An API command for the door (apps/api adapters/chat-door): the API's key and audience, exactly the fields aud, cmd,
 * exp, jti, kid and the command's own, each in its form; its first field's value and all its fields, or null. A
 * sign-in ticket never passes.
 */
export async function readApiCommand(
  apiKeys: KeyMap,
  cmd: keyof typeof API_COMMANDS,
  token: string,
  now: Date,
): Promise<{
  readonly value: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly jti: string;
  readonly exp: number;
} | null> {
  const forms: Readonly<Record<string, RegExp>> = API_COMMANDS[cmd];
  let body;
  try {
    body = await verifyEnvelope(apiKeys, token, TICKET_AUDIENCE, now);
  } catch (error) {
    if (error instanceof EnvelopeError) return null;
    throw error;
  }
  const names = Object.keys(forms);
  if (
    body.kid !== API_KID ||
    body.cmd !== cmd ||
    Object.keys(body).sort().join() !== ["aud", "cmd", "exp", "jti", "kid", ...names].sort().join()
  ) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const name of names) {
    const value = body[name];
    if (typeof value !== "string" || !forms[name]?.test(value)) return null;
    fields[name] = value;
  }
  return { value: fields[names[0] ?? ""] ?? "", fields, jti: body.jti, exp: body.exp };
}

/** unset.sh's `end_sessions` (apps/api domains/chat/session-end.ts): its session reference once its jti is new. */
export async function readEndSessions(
  apiKeys: KeyMap,
  browsers: Pick<Browsers, "burn">,
  token: string,
  now: Date,
): Promise<string | null> {
  const read = await readApiCommand(apiKeys, "end_sessions", token, now);
  return read !== null && (await browsers.burn(read.jti, read.exp)) ? read.value : null;
}

/** unset.sh's `erase` (apps/api domains/chat/lifecycle.ts): the deleted member's localpart once its jti is new. */
export async function readErase(
  apiKeys: KeyMap,
  browsers: Pick<Browsers, "burn">,
  token: string,
  now: Date,
): Promise<string | null> {
  const read = await readApiCommand(apiKeys, "erase", token, now);
  return read !== null && (await browsers.burn(read.jti, read.exp)) ? read.value : null;
}

/**
 * Ends every chat device one unset.sh session signed in, as Log out does for each: the device ends first, then the
 * row and its lock key go. `unavailable` when one could not be ended; the rows it ended are gone, and the API retries.
 */
export async function endSessions(
  ports: Pick<DoorPorts, "browsers" | "chat">,
  sessionRef: string,
): Promise<"ended" | "unavailable"> {
  let outcome: "ended" | "unavailable" = "ended";
  for (const row of await ports.browsers.findSession(sessionRef)) {
    if (!(await ports.chat.endDevice(row))) {
      outcome = "unavailable";
      continue;
    }
    await ports.browsers.remove(row);
  }
  return outcome;
}
