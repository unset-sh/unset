// The API's side of the chat envelopes (packages/chat-envelope) and of the chat homeserver: the Ed25519 keys it signs
// with, the door's lookups it verifies, and what it does to a member's Matrix account through Synapse's client API
// (Matrix client-server API v1.18), signing in with its own server ticket (kid `api`, aud `chat-server`, exactly
// `localpart`), which apps/chat-server-policy ticket_login.py accepts as login and as user-interactive auth. Synapse is
// one fixed, configured origin on the internal network `chat`, reached through the egress guard. No admin API, no
// admin token: ending a device is a sign-in on it and `/logout`; ending them all is `/delete_devices`; deleting an
// account is `/account/deactivate`. Each token lives only for the call that uses it. Nothing here logs a localpart,
// DID or token.
import { createPrivateKey } from "node:crypto";
import { type EnvelopeBody, EnvelopeError, type KeyMap, signEnvelope, verifyEnvelope } from "@unset-sh/chat-envelope";
import { type Field, Secret } from "@unset-sh/server-kit";
import type { ChatServer, Localpart } from "../../domains/chat/account.ts";
import { type BurnJti, DOOR_ASK_AUDIENCE, parseDoorAsk, type ReadDoorAsk } from "../../domains/chat/door-ask.ts";
import type { Fetch } from "../egress/index.ts";

/** The key id the door and the homeserver know the API's ticket key by. */
export const API_KID = "api";
const SERVER_AUDIENCE = "chat-server";
const LIFETIME_S = 60;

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

/** Signs with the ticket key, kid `api`: a sign-in ticket, `end_sessions` or `count` for the door, a server ticket. */
export const createTicketSigner =
  (key: CryptoKey) =>
  (body: EnvelopeBody): Promise<string> =>
    signEnvelope(key, API_KID, body);

const DEVICE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/** A device id of the door's form (16 of A-Z0-9) for the API's own short sign-in. */
const serverDevice = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => DEVICE_ALPHABET[byte % 36]).join("");

type Answer = { readonly status: number; readonly body: Record<string, unknown> };

/** Synapse's client API, signed in by server tickets. Every operation is safe to repeat and never throws. */
export function createChatServer(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EnvelopeBody) => Promise<string>;
  readonly now?: () => Date;
}): ChatServer {
  const now = options.now ?? (() => new Date());
  async function call(path: string, body: object | undefined, token?: string): Promise<Answer> {
    const response = await options.fetch(new URL(`/_matrix/client/v3${path}`, options.origin), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json: unknown = await response.json().catch(() => null);
    return { status: response.status, body: typeof json === "object" && json !== null ? { ...json } : {} };
  }
  const auth = async (localpart: Localpart) => ({
    type: "org.unset.ticket",
    identifier: { type: "m.id.user", user: localpart },
    ticket: await options.sign({
      aud: SERVER_AUDIENCE,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + LIFETIME_S,
      localpart,
    }),
  });
  /** A sign-in on `deviceId`: its token, "deactivated" for an account Synapse closed, or null. */
  async function signIn(localpart: Localpart, deviceId: string): Promise<string | "deactivated" | null> {
    const answer = await call("/login", { ...(await auth(localpart)), device_id: deviceId });
    if (answer.status === 403 && answer.body.errcode === "M_USER_DEACTIVATED") return "deactivated";
    return answer.status === 200 && typeof answer.body.access_token === "string" ? answer.body.access_token : null;
  }
  /** A request behind user-interactive auth: asked once for its session, then again with a fresh server ticket. */
  async function authorised(localpart: Localpart, path: string, body: object, token: string): Promise<boolean> {
    const asked = await call(path, body, token);
    if (asked.status !== 401 || typeof asked.body.session !== "string") return asked.status === 200;
    const session = asked.body.session;
    return (await call(path, { ...body, auth: { ...(await auth(localpart)), session } }, token)).status === 200;
  }
  /** Runs `job` signed in on `deviceId`; an account Synapse deactivated has nothing left to end. */
  async function signedIn(localpart: Localpart, deviceId: string, job: (token: string) => Promise<boolean>) {
    try {
      const token = await signIn(localpart, deviceId);
      if (token === "deactivated") return true;
      return token !== null && (await job(token));
    } catch {
      return false;
    }
  }
  // `/logout` deletes the device it is called with, every token on it included.
  const logOut = async (token: string) => (await call("/logout", {}, token)).status === 200;

  return {
    // The first sign-in makes the user (ticket_login.py); logging it out deletes its device, so none is left behind.
    create: (localpart) => signedIn(localpart, serverDevice(), logOut),
    // A sign-in on the device itself (Synapse keeps an existing device), then its own /logout.
    endDevice: (localpart, deviceId) => signedIn(localpart, deviceId, logOut),
    endDevices: (localpart) => {
      const own = serverDevice();
      return signedIn(localpart, own, async (token) => {
        const listed = await call("/devices", undefined, token);
        const devices = Array.isArray(listed.body.devices) ? (listed.body.devices as { device_id?: unknown }[]) : null;
        const others = devices?.map((d) => d.device_id).filter((id) => typeof id === "string" && id !== own);
        const ended =
          others !== undefined &&
          (others.length === 0 || (await authorised(localpart, "/delete_devices", { devices: others }, token)));
        return (await logOut(token)) && ended;
      });
    },
    // erase: true also forgets what the member sent, for anyone who joins later (Matrix spec, account deactivation).
    deactivate: (localpart) =>
      signedIn(localpart, serverDevice(), (token) =>
        authorised(localpart, "/account/deactivate", { erase: true }, token),
      ),
  };
}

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
