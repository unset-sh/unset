// The door's two internal callers, signing with its Ed25519 key (kid `door`): Synapse (ticket login, `/logout`, vault
// checks) and the API (lookups and device ends). Both are fixed internal origins, each call capped at 5 s; nothing
// identifying is logged. See docs/design.md.
import { createPrivateKey } from "node:crypto";
import { type EnvelopeBody, signEnvelope } from "@unset-sh/chat-envelope";
import { requestIdHeaders } from "@unset-sh/server-kit";
import type { ChatServer, Minted } from "./domain/browser.ts";
import type { Lookup, Lookups, SafetyOutcome } from "./routes.ts";

const KID = "door";
const LIFETIME_S = 60;
const TIMEOUT_MS = 5_000;
/** A key copy goes to or comes from the member's own PDS, up to 5 MiB: the API gives that call 30 s. */
const SPACE_COPY_TIMEOUT_MS = 45_000;

export type Tls = { readonly cert: string; readonly key: string; readonly ca: string };
type Caller = {
  readonly origin: string;
  readonly key: CryptoKey;
  readonly tls?: Tls;
  readonly now?: () => Date;
  readonly fetcher?: typeof fetch;
};

/** The WebCrypto signing key for a PKCS #8 PEM Ed25519 private key (`openssl genpkey -algorithm ed25519`). */
export const importSigningKey = (pem: string): Promise<CryptoKey> =>
  crypto.subtle.importKey("pkcs8", createPrivateKey(pem).export({ type: "pkcs8", format: "der" }), "Ed25519", false, [
    "sign",
  ]);

/** A freshly signed envelope for `aud` with `fields`. */
function sealer(options: Caller, aud: string) {
  const now = options.now ?? (() => new Date());
  return (fields: Readonly<Record<string, string>>): Promise<string> => {
    const body: EnvelopeBody = {
      aud,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + LIFETIME_S,
      ...fields,
    };
    return signEnvelope(options.key, KID, body);
  };
}

/** POSTs `body` as JSON to `path`; the response, or null when nothing answered in time. */
function poster(options: Caller, timeoutMs = TIMEOUT_MS) {
  const send = options.fetcher ?? fetch;
  return async (path: string, body: object, headers: Record<string, string> = {}): Promise<Response | null> => {
    try {
      return await send(new URL(path, options.origin), {
        method: "POST",
        headers: { "content-type": "application/json", ...requestIdHeaders(), ...headers },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
    } catch {
      return null;
    }
  };
}

/** The status of a GET of `path` with `token`, or null when nothing answered in time. */
function getter(options: Caller) {
  const send = options.fetcher ?? fetch;
  return async (path: string, token: string): Promise<number | null> => {
    try {
      const response = await send(new URL(path, options.origin), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
      await response.body?.cancel();
      return response.status;
    } catch {
      return null;
    }
  };
}

/** POSTs a freshly signed envelope for `aud` to `path`. */
function caller(options: Caller, aud: string) {
  const seal = sealer(options, aud);
  const post = poster(options);
  return async (path: string, fields: Readonly<Record<string, string>>) => post(path, { envelope: await seal(fields) });
}

const json = async (response: Response): Promise<Record<string, unknown> | null> => {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * Synapse's side of the door's ChatServer: the ticket login and `/logout`. A 403 from the login is a refusal (a ticket
 * spent, too old or for another member, or a deactivated account); anything else unanswered is unavailable.
 */
export function createSignIn(
  options: Caller,
): Pick<ChatServer, "logIn" | "logOut" | "envelope" | "archive" | "vaultless"> {
  const seal = sealer(options, "chat-server");
  const post = poster(options);
  const get = getter(options);
  const now = options.now ?? (() => new Date());
  return {
    async logIn(ticket, localpart, deviceId) {
      const response = await post("/_matrix/client/v3/login", {
        type: "org.unset.door",
        identifier: { type: "m.id.user", user: localpart },
        envelope: await seal({ ticket }),
        // The module takes a door envelope only with this session, which no UIA session is (ticket_login.py).
        session: "login",
        device_id: deviceId,
      });
      if (response === null) return "unavailable";
      const body = await json(response);
      if (response.status === 403) return "refused";
      const token = body?.access_token;
      const lifetime = body?.expires_in_ms;
      if (response.status !== 200 || typeof token !== "string" || body?.device_id !== deviceId) return "unavailable";
      // Synapse's session_lifetime always sets one; without it the page renews in a day, as the session would end.
      const ms = typeof lifetime === "number" && lifetime > 0 ? lifetime : 86_400_000;
      return { token, expiresAt: new Date(now().getTime() + ms).toISOString() } satisfies Minted;
    },
    envelope: (ticket) => seal({ ticket }),
    // The module reads the vault itself and only appends (ticket_login.py archive_vault): no browser writes the archive.
    async archive(localpart) {
      const response = await post("/_synapse/client/unset/archive-vault", {
        envelope: await seal({ localpart, cmd: "archive_vault" }),
      });
      await response?.body?.cancel();
      if (response?.status === 200) return "archived";
      return response?.status === 409 ? "conflict" : "unavailable";
    },
    async vaultless(token, userId) {
      const [backup, key] = await Promise.all([
        get("/_matrix/client/v3/room_keys/version", token),
        get(`/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/m.secret_storage.default_key`, token),
      ]);
      return backup === 404 && key === 404;
    },
    async logOut(token) {
      const response = await post("/_matrix/client/v3/logout", {}, { authorization: `Bearer ${token}` });
      await response?.body?.cancel();
    },
  };
}

/** The API's answer to a block, report or file deletion: done, its 404 (no such partner or file), or anything else. */
async function safety(response: Response | null): Promise<SafetyOutcome> {
  await response?.body?.cancel();
  if (response?.status === 404) return "not_found";
  return response !== null && response.status >= 200 && response.status < 300 ? "done" : "unavailable";
}

export function createLookups(options: Caller): Lookups {
  const post = caller(options, "api");
  const seal = sealer(options, "api");
  const send = poster(options);
  const sendCopy = poster(options, SPACE_COPY_TIMEOUT_MS);
  const copyAsk = async (viewer: { did: string; sessionRef: string }, op: string) =>
    seal({ cmd: "space_copy", viewer: viewer.did, sessionRef: viewer.sessionRef, op });
  const ask = async (path: string, fields: Record<string, string>, field: string): Promise<Lookup | "limited"> => {
    const response = await post(path, fields);
    if (response?.status === 404) return null;
    if (response?.status === 403 && (await json(response))?.code === "new_member_limit") return "limited";
    const body = response?.status === 200 ? await json(response) : undefined;
    const value = body?.[field];
    if (typeof value !== "string") return "unavailable";
    return {
      value,
      ...(body?.friend === true ? { friend: true } : {}),
      ...(typeof body?.handle === "string" ? { handle: body.handle } : {}),
      ...(body?.official === true ? { official: true } : {}),
      ...(body?.newMember === true ? { newMember: true } : {}),
      ...(typeof body?.keyResetAt === "string" && !Number.isNaN(Date.parse(body.keyResetAt))
        ? { keyResetAt: body.keyResetAt }
        : {}),
    };
  };
  return {
    contact: (viewer, did) =>
      ask(
        "/chat-door/contacts",
        { cmd: "contact", viewer: viewer.did, sessionRef: viewer.sessionRef, did },
        "localpart",
      ),
    name: async (viewer, localpart) => {
      const answer = await ask(
        "/chat-door/names",
        { cmd: "name", viewer: viewer.did, sessionRef: viewer.sessionRef, localpart },
        "name",
      );
      return answer === "limited" ? "unavailable" : answer;
    },
    async endDevice(viewer, deviceId) {
      const fields = { cmd: "end_device", viewer: viewer.did, sessionRef: viewer.sessionRef, deviceId };
      const response = await post("/chat-door/devices/end", fields);
      await response?.body?.cancel();
      return response?.status === 200;
    },
    async passkeys(viewer, has) {
      const fields = { cmd: "passkeys", viewer: viewer.did, sessionRef: viewer.sessionRef, has: has ? "yes" : "no" };
      const response = await post("/chat-door/passkeys", fields);
      await response?.body?.cancel();
      return response?.status === 200;
    },
    async verifyPasskey(viewer, challenge, assertion) {
      const fields = {
        cmd: "verify_passkey",
        viewer: viewer.did,
        sessionRef: viewer.sessionRef,
        challenge,
      };
      const response = await send("/chat-door/passkeys/verify", {
        envelope: await seal(fields),
        assertion,
      });
      const body = response?.status === 200 ? await json(response) : null;
      if (response !== null && body === null) await response.body?.cancel();
      return typeof body?.credentialId === "string" ? body.credentialId : null;
    },
    deleteMedia: async (viewer, mediaId) =>
      safety(
        await post("/chat-door/media/delete", {
          cmd: "delete_media",
          viewer: viewer.did,
          sessionRef: viewer.sessionRef,
          mediaId,
        }),
      ),
    block: async (viewer, localpart) =>
      safety(
        await post("/chat-door/blocks", { cmd: "block", viewer: viewer.did, sessionRef: viewer.sessionRef, localpart }),
      ),
    async report(viewer, localpart, report) {
      const fields = { cmd: "report", viewer: viewer.did, sessionRef: viewer.sessionRef, localpart };
      return safety(await send("/chat-door/reports", { envelope: await seal(fields), ...report }));
    },
    async spaceCopyStatus(viewer) {
      const response = await post("/chat-door/space-copies/status", {
        cmd: "space_copy",
        viewer: viewer.did,
        sessionRef: viewer.sessionRef,
        op: "status",
      });
      const body = response?.status === 200 ? await json(response) : null;
      if (typeof body?.available !== "boolean") return null;
      return {
        available: body.available,
        writable: body.writable === true,
        savedAt: typeof body.savedAt === "string" ? body.savedAt : null,
        keyCount: Number.isSafeInteger(body.keyCount) ? (body.keyCount as number) : null,
      };
    },
    async saveSpaceCopy(viewer, file, keyCount) {
      const envelope = await copyAsk(viewer, "save");
      const response = await sendCopy("/chat-door/space-copies", { envelope, file, keyCount });
      await response?.body?.cancel();
      return response?.status === 200;
    },
    async readSpaceCopy(viewer) {
      const response = await sendCopy("/chat-door/space-copies/read", { envelope: await copyAsk(viewer, "read") });
      if (response?.status === 404) return null;
      const file = response?.status === 200 ? (await json(response))?.file : undefined;
      return typeof file === "string" ? { value: file } : "unavailable";
    },
    async setup(viewer, state) {
      const fields = { cmd: "setup", viewer: viewer.did, sessionRef: viewer.sessionRef, state };
      const response = await post("/chat-door/setup", fields);
      await response?.body?.cancel();
      return response?.status === 200;
    },
  };
}
