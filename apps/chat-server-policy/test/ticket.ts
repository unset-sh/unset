// Sign-in for the black-box tests, as the API and the chat door do it (unset_chat_policy/ticket_login.py), with the
// root compose.yaml's local-only keys: the API's ticket key from a seed of 32 bytes of 0x01, the door's of 0x02 (and
// its next key, 0x04, which Synapse holds beside it) and the API's erase key of 0x03.
import { createPrivateKey } from "node:crypto";
import {
  API_ROLE,
  DOOR_ROLE,
  type EnvelopeBody,
  ERASE_ROLE,
  type Role,
  signEnvelope,
  signingKey,
} from "../../../packages/chat-envelope/src/index.ts";

const PKCS8_ED25519 = "302e020100300506032b657004220420";
const keyOf = (role: Role, fill: number) =>
  signingKey(
    role,
    createPrivateKey({
      key: Buffer.concat([Buffer.from(PKCS8_ED25519, "hex"), Buffer.alloc(32, fill)]),
      format: "der",
      type: "pkcs8",
    })
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
  );
/** The API's local-only ticket key, for the API's own adapter in server-ops.test.ts. */
export const API_KEY = await keyOf(API_ROLE, 1);
/** The door's local-only key, for a real door in apps/chat's passkey end-to-end test. */
export const DOOR_KEY = await keyOf(DOOR_ROLE, 2);
/** The door's next key, which Synapse accepts beside DOOR_KEY, as while the door's key is replaced. */
export const DOOR_NEXT_KEY = await keyOf(DOOR_ROLE, 4);
/** The API's local-only erase key, which deletes accounts. */
export const ERASE_KEY = await keyOf(ERASE_ROLE, 3);

const value = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
const claims = (aud: string, lifetime = 60) => ({ aud, jti: value(16), exp: Math.floor(Date.now() / 1000) + lifetime });

const draw = (alphabet: string, length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => alphabet[b % alphabet.length]).join("");
/** A fresh chat localpart: 24 random lower-case letters and digits, as the API draws one. */
export const newLocalpart = (): string => draw("abcdefghijklmnopqrstuvwxyz0123456789", 24);
/** A fresh device id as the door draws one: 16 of A-Z0-9. */
export const newDeviceId = (): string => draw("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 16);

/** The API's sign-in ticket (apps/api domains/chat/ticket.ts) for the door. */
export const signInTicket = (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  signEnvelope(API_KEY.key, API_KEY.kid, {
    ...claims("chat-door"),
    did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    localpart,
    sessionRef: value(32),
    state: value(32),
    gate: "passkey",
    ...fields,
  });

/** The door's envelope around a sign-in ticket (apps/chat-door upstream.ts). */
export const doorEnvelope = (
  ticket: string,
  fields: Partial<EnvelopeBody> = {},
  { key, kid } = DOOR_KEY,
): Promise<string> => signEnvelope(key, kid, { ...claims("chat-server"), ticket, ...fields });

/** The API's server ticket (apps/api adapters/chat-server). */
export const serverTicket = (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  signEnvelope(API_KEY.key, API_KEY.kid, { ...claims("chat-server"), localpart, ...fields });

/** The API's word that `friend` is a friend of the member it signs for (apps/api adapters/chat-server befriend). */
export const friendTicket = (localpart: string, friend: string): Promise<string> =>
  signEnvelope(API_KEY.key, API_KEY.kid, { ...claims("chat-server"), localpart, cmd: "friend", friend });

/** The API's erase ticket (apps/api adapters/chat-server deactivate). */
export const eraseTicket = (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  signEnvelope(ERASE_KEY.key, ERASE_KEY.kid, { ...claims("chat-server"), localpart, ...fields });

/** The API's lost-everything reset ticket (apps/api modules/chat): the erase key, `cmd` force_reset. */
export const forceResetTicket = (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  signEnvelope(ERASE_KEY.key, ERASE_KEY.kid, { ...claims("chat-server"), localpart, cmd: "force_reset", ...fields });

/** The login bodies, as `POST /_matrix/client/v3/login` and user-interactive auth take them. */
export const identifier = (localpart: string) => ({ type: "m.id.user", user: localpart });
export const doorLogin = async (localpart: string, deviceId: string, envelope?: string) => ({
  type: "org.unset.door",
  identifier: identifier(localpart),
  envelope: envelope ?? (await doorEnvelope(await signInTicket(localpart))),
  session: "login",
  device_id: deviceId,
});
/** "Start setup again"'s stage: the door's envelope around a `reset` ticket, for the UIA session it names. */
export const resetAuth = async (localpart: string, session: unknown, gate = "reset") => ({
  type: "org.unset.reset",
  identifier: identifier(localpart),
  envelope: await doorEnvelope(await signInTicket(localpart, { gate })),
  session,
});
/** The lost-everything reset's stage: the door's envelope around a force_reset ticket, for the UIA session it names. */
export const forceResetAuth = async (localpart: string, session: unknown, ticket: string, envelope?: string) => ({
  type: "org.unset.force_reset",
  identifier: identifier(localpart),
  envelope: envelope ?? (await doorEnvelope(ticket)),
  session,
});
/** The door's `archive_vault` envelope (apps/chat-door upstream.ts archive). */
export const archiveEnvelope = (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  signEnvelope(DOOR_KEY.key, DOOR_KEY.kid, { ...claims("chat-server"), localpart, cmd: "archive_vault", ...fields });

/** The door's envelope around a force_reset ticket, as the page brings it back from the lost hop. */
export const forceResetEnvelope = async (localpart: string, fields: Partial<EnvelopeBody> = {}): Promise<string> =>
  doorEnvelope(await forceResetTicket(localpart, fields));

/** The door's archive of `localpart`'s vault (apps/chat-door POST /vault/archive), for the page's `door.archive`. */
export const doorArchive = async (base: string, localpart: string): Promise<boolean> =>
  (await archiveVault(base, await archiveEnvelope(localpart))).status === 200;

/** The module's archive resource, as the door calls it. */
export async function archiveVault(base: string, envelope: string) {
  const res = await fetch(`${base}/_synapse/client/unset/archive-vault`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ envelope }),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> } as Answer;
}
/** A server ticket offered as a login type, as it was before the server-login resource: Synapse refuses it. */
export const serverAuth = async (localpart: string, ticket?: string) => ({
  type: "org.unset.ticket",
  identifier: identifier(localpart),
  ticket: ticket ?? (await serverTicket(localpart)),
});
export const eraseAuth = async (localpart: string, session: unknown, ticket?: string) => ({
  type: "org.unset.erase",
  identifier: identifier(localpart),
  ticket: ticket ?? (await eraseTicket(localpart)),
  session,
});

/** The module's server-login resource: a server ticket for a login token. */
export async function serverLoginToken(base: string, ticket: string) {
  const res = await fetch(`${base}/_synapse/client/unset/server-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticket }),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> } as Answer;
}

/** The API's sign-in on `deviceId`: the server ticket traded for a login token, then `m.login.token`. */
export async function serverSignIn(base: string, localpart: string, deviceId = newDeviceId()) {
  const traded = await serverLoginToken(base, await serverTicket(localpart));
  return matrix(base, "POST", "/login", { type: "m.login.token", token: traded.body.login_token, device_id: deviceId });
}

export type Answer = { readonly status: number; readonly body: Record<string, unknown> };

/** A client-server API call (Matrix v1.18), with the token when given. */
export async function matrix(base: string, method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${base}/_matrix/client/v3${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> } as Answer;
}

/** A member signed in through the door: a new account on its first sign-in. */
export async function signIn(base: string, localpart = newLocalpart(), deviceId = newDeviceId()) {
  const answer = await matrix(base, "POST", "/login", await doorLogin(localpart, deviceId));
  if (answer.status !== 200) throw new Error(`login: ${answer.status} ${String(answer.body.errcode)}`);
  return {
    localpart,
    userId: String(answer.body.user_id),
    deviceId: String(answer.body.device_id),
    token: String(answer.body.access_token),
    expiresInMs: answer.body.expires_in_ms as number | undefined,
  };
}
