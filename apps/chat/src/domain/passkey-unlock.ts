// The recovery key unlocked by an unset.cc chat passkey: the browser wraps the key with one derived from the passkey's
// PRF output (HKDF-SHA-256, then AES-256-GCM, bound to the credential id and the chat user id). The door keeps only the
// wrapped key and the PRF output never leaves the page. The same assertion is the door's sign-in gate. The typed
// recovery key stays the fallback (docs/encryption.md).

import type { ChatState } from "./chat.ts";
import type { RetiredPasskeys } from "./door.ts";

/** A passkey's answer as the door takes it: the JSON form, with no extension results, and the PRF output apart. */
export type PasskeyAnswer = {
  readonly response: { readonly id: string } & Record<string, unknown>;
  /** The PRF output for the salt asked for; null when the passkey or browser gave none. */
  readonly prf: Uint8Array | null;
};

/** navigator.credentials as the page uses it (domain/webauthn.ts); null when the person cancelled or it failed. */
export type Authenticator = {
  /** `allow`: the base64url ids of the only passkeys to offer; none offers any. */
  get(challenge: Uint8Array, salt: Uint8Array, allow?: readonly string[]): Promise<PasskeyAnswer | null>;
  create(
    challenge: Uint8Array,
    user: { readonly id: Uint8Array; readonly name: string },
    salt: Uint8Array,
  ): Promise<PasskeyAnswer | null>;
};

const text = new TextEncoder();
const sha256 = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", text.encode(value)));

// A spread of a megabyte-long array overflows the call stack, so the string is built byte by byte.
export const toBase64url = (bytes: Uint8Array): string =>
  btoa(bytes.reduce((binary, byte) => binary + String.fromCharCode(byte), ""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Unpadded base64url's bytes; null for anything else (atob refuses a length no encoding has). */
export function fromBase64url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  try {
    return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The PRF salt: public and fixed for this one purpose, so every browser gets the same 32 bytes from one passkey. */
export const prfSalt = (): Promise<Uint8Array> => sha256("unset.cc chat recovery v1");

/** The sign-in assertion's challenge, as the door derives it (domain/passkey.ts signInChallenge). */
export const signInChallenge = (jti: string): Promise<Uint8Array> => sha256(`unset.cc chat sign-in v1\0${jti}`);

/**
 * What a ticket says the page must do before it redeems: `door` asks for the chat passkey. Read without its signature,
 * which the door checks.
 */
export function ticketGate(ticket: string): { readonly jti: string; readonly gate: "passkey" | "door" } | null {
  const body = fromBase64url(ticket.split(".")[1] ?? "");
  if (body === null) return null;
  try {
    const { jti, gate } = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    return typeof jti === "string" && (gate === "passkey" || gate === "door") ? { jti, gate } : null;
  } catch {
    return null;
  }
}

async function wrapping(prf: Uint8Array, credentialId: string, userId: string) {
  const material = await crypto.subtle.importKey("raw", new Uint8Array(prf), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: text.encode(`unset.cc recovery-key wrap v1\0${credentialId}`),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { key, additionalData: text.encode(`${credentialId}\0${userId}`) };
}

/** The recovery key wrapped for one passkey: base64url of a fresh 12-byte IV and the AES-GCM ciphertext. */
export async function wrapKey(prf: Uint8Array, credentialId: string, userId: string, recoveryKey: string) {
  const { key, additionalData } = await wrapping(prf, credentialId, userId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, text.encode(recoveryKey));
  return toBase64url(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

/** The recovery key back, or null for another passkey's output, another user or credential, or a changed blob. */
export async function unwrapKey(prf: Uint8Array, credentialId: string, userId: string, wrapped: string) {
  const bytes = fromBase64url(wrapped);
  if (bytes === null || bytes.length < 29) return null;
  const { key, additionalData } = await wrapping(prf, credentialId, userId);
  try {
    const iv = bytes.slice(0, 12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, bytes.slice(12));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/**
 * The answer to a door-gated ticket: the assertion over its challenge, and its PRF output for the wrapped key. Only the
 * passkeys in `allow`, the door's own list, are offered, so one removed at a key reset is not.
 */
export async function passkeySignIn(
  authenticator: Authenticator,
  jti: string,
  allow: readonly string[] = [],
  salt?: Uint8Array,
): Promise<PasskeyAnswer | null> {
  return authenticator.get(await signInChallenge(jti), salt ?? (await prfSalt()), allow);
}

/** How adding a passkey ended: `no_prf` is kept but cannot unlock, so the recovery key stays this browser's unlock. */
export type AddOutcome = "added" | "no_prf" | "failed" | "sign_in_again";

/**
 * Adds a chat passkey for `userId` with the challenge this browser's sign-in drew, and the recovery key wrapped for it
 * when it gives a PRF output. `keep` posts it to the door (domain/door.ts addPasskey).
 */
export async function addPasskey(
  authenticator: Authenticator,
  keep: (
    response: PasskeyAnswer["response"],
    wrappedKey: string | null,
  ) => Promise<"added" | "sign_in_again" | "failed">,
  challenge: Uint8Array,
  userId: string,
  recoveryKey: string,
): Promise<AddOutcome> {
  const localpart = /^@([^:]+):/.exec(userId)?.[1] ?? userId;
  const made = await authenticator.create(
    challenge,
    { id: text.encode(localpart), name: "Messages on unset.cc" },
    await prfSalt(),
  );
  if (made === null) return "failed";
  const wrapped = made.prf === null ? null : await wrapKey(made.prf, made.response.id, userId, recoveryKey);
  const kept = await keep(made.response, wrapped);
  if (kept !== "added") return kept;
  return wrapped === null ? "no_prf" : "added";
}

/**
 * The member's unset.sh passkey as their way to unlock: asked for on unset.sh's rpId with their salt from the door, which
 * `link` posts the wrapped key to. Null when there is none to use here (no salt, a cancelled prompt, no Related Origin
 * Requests, or no PRF output); the challenge is then still unspent for a chat passkey.
 */
export async function linkPasskey(
  web: Authenticator,
  salt: Uint8Array | null,
  link: (response: PasskeyAnswer["response"], wrappedKey: string) => Promise<"added" | "sign_in_again" | "failed">,
  challenge: Uint8Array,
  userId: string,
  recoveryKey: string,
): Promise<AddOutcome | null> {
  if (salt === null) return null;
  const answer = await web.get(challenge, salt);
  if (answer?.prf == null) return null;
  return link(answer.response, await wrapKey(answer.prf, answer.response.id, userId, recoveryKey));
}

/**
 * "Use an older passkey": the old recovery keys a retired passkey unwraps, newest first. Its unset.sh passkey is asked
 * first, then the door's own; `none` when no passkey was retired, null when the prompt was cancelled or refused.
 */
export async function retiredKeys(
  ports: {
    readonly offer: () => Promise<RetiredPasskeys | null>;
    readonly open: (response: PasskeyAnswer["response"]) => Promise<readonly string[] | null>;
    readonly authenticator: Authenticator;
    readonly web: Authenticator | null;
  },
  userId: string,
): Promise<readonly string[] | "none" | null> {
  const offer = await ports.offer();
  if (offer === null) return "none";
  let answer: PasskeyAnswer | null = null;
  if (offer.web !== null && ports.web !== null)
    answer = await ports.web.get(offer.challenge, offer.web.salt, offer.web.credentials);
  if (answer === null && offer.door.length > 0)
    answer = await ports.authenticator.get(offer.challenge, await prfSalt(), offer.door);
  if (answer?.prf == null) return null;
  const wrapped = await ports.open(answer.response);
  if (wrapped === null) return null;
  const keys = [];
  for (const blob of wrapped) {
    const key = await unwrapKey(answer.prf, answer.response.id, userId, blob);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/**
 * The chat's states with the recovery key a passkey unwrapped fed to the first locked state, once. A key that no longer
 * opens the vault leaves the locked state to ask. `unlocking()` is true while it runs.
 */
export function unlockWith(key: string | null, onState: (state: ChatState) => void) {
  let held = key;
  let running = false;
  return {
    onState(state: ChatState) {
      if (state.kind !== "locked" || held === null) return onState(state);
      const unwrapped = held;
      held = null;
      running = true;
      onState({ kind: "signing_in" });
      void state.unlock(unwrapped).then((outcome) => {
        running = false;
        if (outcome !== "unlocked") onState(state);
      });
    },
    unlocking: () => running,
  };
}
