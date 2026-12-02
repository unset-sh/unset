// The API's side of the chat envelopes (packages/chat-envelope): the Ed25519 keys it signs with, chat-admin's
// `create_account` and `deactivate` (apps/chat-admin, `POST /commands {envelope}`, kid `api`), and the sign-in ticket
// the door on unset.cc verifies. chat-admin is one fixed, configured origin on the internal network, reached over mutual TLS
// outside dev and test as the image worker is (adapters/image-worker); the egress guard has no client certificate, so
// it does not carry this hop. Nothing here logs a localpart, DID or token.
import { createPrivateKey } from "node:crypto";
import { type EnvelopeBody, EnvelopeError, type KeyMap, signEnvelope, verifyEnvelope } from "@unset-sh/chat-envelope";
import { type Field, Secret } from "@unset-sh/server-kit";
import type { CreateChatAccount, DeactivateChatAccount, Localpart } from "../../domains/chat/account.ts";
import { type BurnJti, DOOR_ASK_AUDIENCE, parseDoorAsk, type ReadDoorAsk } from "../../domains/chat/door-ask.ts";
import type { TicketSigner } from "../../domains/chat/ticket.ts";

/** The key id chat-admin and the door know the API's public keys by. */
export const API_KID = "api";
const AUDIENCE = "chat-admin";
const LIFETIME_S = 60;
const TIMEOUT_MS = 5_000;

const isEd25519 = (pem: string): boolean => {
  try {
    return createPrivateKey(pem).asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
};

/**
 * An Ed25519 private key as a PKCS #8 PEM file named by `<KEY>_FILE` (`openssl genpkey -algorithm ed25519`), optional
 * like any feature key; the chat rule in config.ts says when it must be set.
 */
export const ed25519KeyFile = (): Field<Secret | undefined> => ({
  kind: "secretFile",
  optional: true,
  allowed: "an Ed25519 private key, PKCS #8 PEM",
  parse: (raw) => (isEd25519(raw) ? new Secret(raw) : undefined),
});

/** The WebCrypto signing key for a PEM `ed25519KeyFile` accepted. Not extractable. */
export const importSigningKey = (pem: Secret): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "pkcs8",
    createPrivateKey(pem.reveal()).export({ type: "pkcs8", format: "der" }),
    "Ed25519",
    false,
    ["sign"],
  );

export const createTicketSigner =
  (key: CryptoKey): TicketSigner =>
  (body) =>
    signEnvelope(key, API_KID, body);

export type ChatAdminTls = { readonly cert: string; readonly key: string; readonly ca: string };

export type ChatAdminOptions = {
  readonly origin: string;
  readonly key: CryptoKey;
  readonly tls?: ChatAdminTls;
  readonly now?: () => Date;
  readonly fetcher?: typeof fetch;
};

/** One signed account command for one localpart: true only on chat-admin's 200. Never throws. */
function accountCommand(options: ChatAdminOptions, cmd: "create_account" | "deactivate") {
  const send = options.fetcher ?? fetch;
  const url = new URL("/commands", options.origin).href;
  const now = options.now ?? (() => new Date());
  return async (localpart: Localpart): Promise<boolean> => {
    const body: EnvelopeBody = {
      aud: AUDIENCE,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + LIFETIME_S,
      cmd,
      user: localpart,
    };
    try {
      const response = await send(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope: await signEnvelope(options.key, API_KID, body) }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  };
}

/** `create_account` for one localpart: true only on chat-admin's 200, which it also answers for an account MAS holds. */
export const createChatAdmin = (options: ChatAdminOptions): CreateChatAccount =>
  accountCommand(options, "create_account");

/**
 * `deactivate` for one localpart, when the member deletes their unset.sh account: true only on chat-admin's 200, which
 * it also answers when MAS holds no such account, so a repeated erasure still succeeds.
 */
export const createChatDeactivation = (options: ChatAdminOptions): DeactivateChatAccount =>
  accountCommand(options, "deactivate");

/** The door's raw Ed25519 public key (CHAT_DOOR_PUBLIC_KEY), as the key map its envelopes are checked with. */
export const doorKeys = async (raw: string): Promise<KeyMap> =>
  new Map([
    ["door", await crypto.subtle.importKey("raw", Buffer.from(raw, "base64url"), "Ed25519", false, ["verify"])],
  ]);

/** The door's lookups: signature, audience, time and fields first, then the jti, burnt only for a well-formed ask. */
export function createDoorAskReader(options: {
  readonly keys: KeyMap;
  readonly burn: BurnJti;
  readonly now?: () => Date;
}): ReadDoorAsk {
  const now = options.now ?? (() => new Date());
  return async (cmd, token) => {
    let body;
    try {
      body = await verifyEnvelope(options.keys, token, DOOR_ASK_AUDIENCE, now());
    } catch (error) {
      if (error instanceof EnvelopeError) return null;
      throw error;
    }
    const ask = parseDoorAsk(body, cmd);
    return ask !== null && (await options.burn(body.jti, body.exp)) ? ask : null;
  };
}
