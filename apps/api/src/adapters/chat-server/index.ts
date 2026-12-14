// The API's side of the chat envelopes (packages/chat-envelope) and of the chat homeserver: the Ed25519 keys it signs
// with, the door's lookups it verifies, and what it does to a member's Matrix account through Synapse's client API
// (see docs/adapters.md, "Chat homeserver"). It signs in with its own server ticket (role `api`); the separate erase
// key (role `erase`) is accepted only to deactivate an account and to list and delete that member's uploads. Nothing
// here logs a localpart, DID or token.
import { createPrivateKey } from "node:crypto";
import {
  DOOR_ROLE,
  type EnvelopeBody,
  EnvelopeError,
  type KeyMap,
  MAX_KEYS_PER_ROLE,
  type Role,
  type SigningKey,
  signEnvelope,
  signingKey,
  verifyEnvelope,
  verifyKeys,
} from "@unset-sh/chat-envelope";
import { type Field, list, Secret, str } from "@unset-sh/server-kit";
import {
  ARCHIVE_TYPE,
  type ChatServer,
  type ChatUpload,
  IGNORED_TYPE,
  type Localpart,
  MEDIA_ID,
  type MediaId,
} from "../../domains/chat/account.ts";
import { type BurnJti, DOOR_ASK_AUDIENCE, parseDoorAsk, type ReadDoorAsk } from "../../domains/chat/door-ask.ts";
import type { Fetch } from "../egress/index.ts";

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
export const ed25519KeyFile = (): Field<Secret | undefined> => ({ ...requiredEd25519KeyFile(), optional: true });

/** The same key file where the entrypoint cannot start without it (the plugin worker's signing key). */
export const requiredEd25519KeyFile = (): Field<Secret> => ({
  kind: "secretFile",
  allowed: "an Ed25519 private key, PKCS #8 PEM",
  parse: (raw) => (isEd25519(raw) ? new Secret(raw) : undefined),
});

/** One role's public keys, raw base64url, comma-separated: the current one, and the next or the last while they swap. */
export const rawPublicKeys = (): Field<readonly string[] | undefined> => {
  const field = list(str({ pattern: /[A-Za-z0-9_-]{43}/ }));
  return {
    ...field,
    allowed: `one or ${MAX_KEYS_PER_ROLE} raw Ed25519 public keys, base64url, comma-separated`,
    parse: (raw) => {
      const keys = field.parse(raw);
      return keys !== undefined && keys.length <= MAX_KEYS_PER_ROLE ? keys : undefined;
    },
    optional: true,
  };
};

/** The WebCrypto signing key for a PEM `ed25519KeyFile` accepted, as `role`, with its kid. Not extractable. */
export const importSigningKey = (role: Role, pem: Secret): Promise<SigningKey> => signingKey(role, pem.reveal());

/** Signs with `signer`: the ticket key (role `api`) for a sign-in ticket, `end_sessions` or `count` for the door and a
 * server ticket, or the erase key (role `erase`). */
export const createTicketSigner =
  ({ key, kid }: SigningKey) =>
  (body: EnvelopeBody): Promise<string> =>
    signEnvelope(key, kid, body);

const MEDIA_PATH = "/_synapse/client/unset/media/delete";
const FRIEND_PATH = "/_synapse/client/unset/friend";
/** Where synapse-s3-storage-provider keeps an upload: its path under media_store_path (media_delete.py key_of). */
const MEDIA_KEY = /^local_content\/[A-Za-z]{2}\/[A-Za-z]{2}\/[A-Za-z]{20}$/;
const isUpload = (item: unknown): item is { media_id: MediaId; key: string } =>
  typeof item === "object" &&
  item !== null &&
  "media_id" in item &&
  "key" in item &&
  typeof item.media_id === "string" &&
  MEDIA_ID.test(item.media_id) &&
  typeof item.key === "string" &&
  MEDIA_KEY.test(item.key);
const DEVICE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const done = async () => true;
/** A device id of the door's form (16 of A-Z0-9) for the API's own short sign-in. */
const serverDevice = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => DEVICE_ALPHABET[byte % 36]).join("");

type Answer = { readonly status: number; readonly body: Record<string, unknown> };

/** Synapse's client API, signed in by server tickets. Every operation is safe to repeat and never throws. */
export function createChatServer(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EnvelopeBody) => Promise<string>;
  /** Signs with the erase key; without it, deactivate is false. */
  readonly signErase?: (body: EnvelopeBody) => Promise<string>;
  readonly now?: () => Date;
}): ChatServer {
  const now = options.now ?? (() => new Date());
  async function call(path: string, body: object | undefined, token?: string, method?: string): Promise<Answer> {
    const url = path.startsWith("/_synapse/") ? path : `/_matrix/client/v3${path}`;
    const response = await options.fetch(new URL(url, options.origin), {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json: unknown = await response.json().catch(() => null);
    return { status: response.status, body: typeof json === "object" && json !== null ? { ...json } : {} };
  }
  const ticket = (sign: (body: EnvelopeBody) => Promise<string>, localpart: Localpart, fields: object = {}) =>
    sign({
      aud: SERVER_AUDIENCE,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + LIFETIME_S,
      localpart,
      ...fields,
    });
  /** A sign-in on `deviceId`: its token, "deactivated" for an account Synapse closed, or null. */
  async function signIn(localpart: Localpart, deviceId: string): Promise<string | "deactivated" | null> {
    const traded = await call("/_synapse/client/unset/server-login", { ticket: await ticket(options.sign, localpart) });
    if (typeof traded.body.login_token !== "string") return null;
    const answer = await call("/login", { type: "m.login.token", token: traded.body.login_token, device_id: deviceId });
    if (answer.status === 403 && answer.body.errcode === "M_USER_DEACTIVATED") return "deactivated";
    return answer.status === 200 && typeof answer.body.access_token === "string" ? answer.body.access_token : null;
  }
  /**
   * Runs `job` signed in on `deviceId`, then logs that sign-in out whatever `job` did, so no token outlives it; an account
   * Synapse deactivated has nothing left to end.
   */
  async function signedIn(localpart: Localpart, deviceId: string, job: (token: string) => Promise<boolean> = done) {
    let token: string | null = null;
    let kept = false;
    try {
      const signed = await signIn(localpart, deviceId);
      if (signed === "deactivated") return true;
      token = signed;
      kept = token !== null && (await job(token));
    } catch {
      // A throw is a no; the sign-in is still logged out below.
    }
    return token !== null && (await logOut(token).catch(() => false)) && kept;
  }
  // `/logout` deletes the device it is called with, every token on it included; 401 means the token is already gone.
  const logOut = async (token: string) => [200, 401].includes((await call("/logout", {}, token)).status);

  /** Deletes the member's key backup versions below the current one (`older`) or through it (`all`), then empties the archive. */
  const deleteBackups = (localpart: Localpart, which: "older" | "all") =>
    signedIn(localpart, serverDevice(), async (token) => {
      const userId = (await call("/account/whoami", undefined, token)).body.user_id;
      if (typeof userId !== "string") return false;
      const current = await call("/room_keys/version", undefined, token);
      if (current.status !== 200 && current.status !== 404) return false;
      const version = current.status === 200 ? Number(current.body.version) : 0;
      if (!Number.isSafeInteger(version)) return false;
      const last = which === "all" ? version : version - 1;
      for (let number = 1; number <= last; number++) {
        const gone = await call(`/room_keys/version/${number}`, undefined, token, "DELETE");
        if (gone.status !== 200 && gone.status !== 404) return false;
      }
      const path = `/user/${encodeURIComponent(userId)}/account_data/${ARCHIVE_TYPE}`;
      return (await call(path, { vaults: [] }, token, "PUT")).status === 200;
    });

  return {
    // The first sign-in makes the user (ticket_login.py); logging it out deletes its device, so none is left behind.
    create: (localpart) => signedIn(localpart, serverDevice()),
    // A sign-in on the device itself (Synapse keeps an existing device), then its own /logout.
    endDevice: (localpart, deviceId) => signedIn(localpart, deviceId),
    // The list from a sign-in of its own, then each device ended as endDevice ends one: no user-interactive auth.
    endDevices: (localpart) => {
      const own = serverDevice();
      return signedIn(localpart, own, async (token) => {
        const listed = await call("/devices", undefined, token);
        const devices = Array.isArray(listed.body.devices) ? (listed.body.devices as { device_id?: unknown }[]) : null;
        const others =
          devices?.map((d) => d.device_id).filter((id): id is string => typeof id === "string" && id !== own) ?? null;
        const ended = [];
        for (const id of others ?? []) ended.push(await signedIn(localpart, id));
        return others !== null && ended.every(Boolean);
      });
    },
    // erase: true also forgets what the member sent, for anyone who joins later (Matrix spec, account deactivation).
    // Asked once for its user-interactive auth session, then again with an erase ticket for that session.
    deactivate: (localpart) =>
      signedIn(localpart, serverDevice(), async (token) => {
        const asked = await call("/account/deactivate", { erase: true }, token);
        const session = asked.body.session;
        if (asked.status !== 401 || typeof session !== "string" || options.signErase === undefined) {
          return asked.status === 200;
        }
        const auth = {
          type: "org.unset.erase",
          identifier: { type: "m.id.user", user: localpart },
          ticket: await ticket(options.signErase, localpart),
          session,
        };
        return (await call("/account/deactivate", { erase: true, auth }, token)).status === 200;
      }),
    forceResetTicket: async (localpart) =>
      options.signErase === undefined ? null : ticket(options.signErase, localpart, { cmd: "force_reset" }),
    // Read, changed and written back with the member's own sign-in: Synapse hides whoever is listed from them.
    // Written only when it changes, so the same list can be applied again at every ticket.
    ignore: (localpart, others, on) =>
      signedIn(localpart, serverDevice(), async (token) => {
        const userId = (await call("/account/whoami", undefined, token)).body.user_id;
        if (typeof userId !== "string") return false;
        const path = `/user/${encodeURIComponent(userId)}/account_data/${IGNORED_TYPE}`;
        const read = await call(path, undefined, token);
        if (read.status !== 200 && read.status !== 404) return false;
        const listed = read.body.ignored_users;
        const users: Record<string, unknown> = {
          ...(typeof listed === "object" && listed !== null && !Array.isArray(listed) ? listed : {}),
        };
        const ids = others.map((other) => `@${other}${userId.slice(userId.indexOf(":"))}`);
        if (ids.every((id) => Object.hasOwn(users, id) === on)) return true;
        for (const id of ids) {
          if (on) users[id] = {};
          else delete users[id];
        }
        return (await call(path, { ignored_users: users }, token, "PUT")).status === 200;
      }),
    async befriend(localpart, friend) {
      const signed = await ticket(options.sign, localpart, { cmd: "friend", friend });
      return (await call(FRIEND_PATH, { ticket: signed }).catch(() => null))?.status === 200;
    },
    // Every version below the current one, by number (Synapse numbers a member's versions 1, 2, ...): the archive any
    // chat token could once rewrite names nothing here. The archive is emptied last, so a failure leaves it for a retry.
    deleteHistory: (localpart) => deleteBackups(localpart, "older"),
    deleteAllBackups: (localpart) => deleteBackups(localpart, "all"),
    async held(localpart) {
      const own = serverDevice();
      let found: Awaited<ReturnType<ChatServer["held"]>> = null;
      const signedOut = await signedIn(localpart, own, async (token) => {
        const [listed, rooms] = await Promise.all([
          call("/devices", undefined, token),
          call("/joined_rooms", undefined, token),
        ]);
        const devices = listed.body.devices;
        const joined = rooms.body.joined_rooms;
        if (listed.status !== 200 || rooms.status !== 200 || !Array.isArray(devices) || !Array.isArray(joined)) {
          return false;
        }
        found = {
          devices: (devices as { device_id?: unknown; display_name?: unknown; last_seen_ts?: unknown }[])
            .filter((device) => device.device_id !== own)
            .map((device) => ({
              name: typeof device.display_name === "string" ? device.display_name : null,
              lastSeenAt: typeof device.last_seen_ts === "number" ? new Date(device.last_seen_ts) : null,
            })),
          joinedRooms: joined.length,
        };
        return true;
      });
      return signedOut ? found : null;
    },
    // No sign-in: the erase key's media ticket names the member, so this works for a deactivated account too.
    async listMedia(localpart, media) {
      if (options.signErase === undefined) return null;
      const named = media === "all" ? "*" : media.join(" ");
      const signed = await ticket(options.signErase, localpart, { cmd: "list_media", media: named });
      const answer = await call(MEDIA_PATH, { ticket: signed }).catch(() => null);
      if (answer?.status === 403 && media !== "all") return "not_yours";
      const listed = answer?.status === 200 ? answer.body.media : null;
      if (!Array.isArray(listed) || !listed.every(isUpload)) return null;
      return listed.map((item): ChatUpload => ({ mediaId: item.media_id, key: item.key }));
    },
    async forgetMedia(localpart, media) {
      if (options.signErase === undefined) return false;
      if (media.length === 0) return true;
      const signed = await ticket(options.signErase, localpart, { cmd: "delete_media", media: media.join(" ") });
      return (await call(MEDIA_PATH, { ticket: signed }).catch(() => null))?.status === 200;
    },
  };
}

/** The door's raw Ed25519 public keys (CHAT_DOOR_PUBLIC_KEY), as the key map its envelopes are checked with. */
export const doorKeys = (raw: readonly string[]): Promise<KeyMap> => verifyKeys(DOOR_ROLE, raw);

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
