// The door's two internal callers, each signing with the door's Ed25519 key (kid `door`): chat-admin's mint_session and
// revoke_session (apps/chat-admin, `POST /commands {envelope}`), and the API's lookups for the member a browser signed
// in as (apps/api `POST /chat-door/contacts` and `/chat-door/names`). Both are fixed, configured origins on internal
// networks, over mutual TLS outside dev and test, each call capped at 5 s. No token, localpart or DID is logged here.
import { createPrivateKey } from "node:crypto";
import { type EnvelopeBody, signEnvelope } from "@unset-sh/chat-envelope";
import type { ChatAdmin, Minted } from "./domain/browser.ts";
import type { Lookup, Lookups } from "./routes.ts";

const KID = "door";
const LIFETIME_S = 60;
const TIMEOUT_MS = 5_000;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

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

/** POSTs a freshly signed envelope for `aud` to `path`; the response, or null when nothing answered in time. */
function caller(options: Caller, aud: string) {
  const send = options.fetcher ?? fetch;
  const now = options.now ?? (() => new Date());
  return async (path: string, fields: Readonly<Record<string, string>>): Promise<Response | null> => {
    const body: EnvelopeBody = {
      aud,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + LIFETIME_S,
      ...fields,
    };
    try {
      return await send(new URL(path, options.origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope: await signEnvelope(options.key, KID, body) }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
    } catch {
      return null;
    }
  };
}

const json = async (response: Response): Promise<Record<string, unknown> | null> => {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export function createChatAdmin(options: Caller): ChatAdmin {
  const post = caller(options, "chat-admin");
  return {
    async mint(ticket, deviceId) {
      const response = await post("/commands", { cmd: "mint_session", deviceId, ticket });
      if (response === null) return "unavailable";
      const body = await json(response);
      // chat-admin refused the ticket (401 `ticket`), saw it before or found no usable account (409).
      if (response.status === 409 || (response.status === 401 && body?.code === "ticket")) return "refused";
      const { token, sessionId, expiresAt } = response.status === 200 ? (body ?? {}) : {};
      if (typeof token !== "string" || typeof sessionId !== "string" || !ULID.test(sessionId)) return "unavailable";
      return { token, sessionId, expiresAt: String(expiresAt) } satisfies Minted;
    },
    async revoke(user, sessionId) {
      const response = await post("/commands", { cmd: "revoke_session", user, sessionId });
      await response?.body?.cancel();
      return response?.status === 200;
    },
  };
}

export function createLookups(options: Caller): Lookups {
  const post = caller(options, "api");
  const ask = async (path: string, fields: Record<string, string>, field: string): Promise<Lookup> => {
    const response = await post(path, fields);
    if (response?.status === 404) return null;
    const value = response?.status === 200 ? (await json(response))?.[field] : undefined;
    return typeof value === "string" ? { value } : "unavailable";
  };
  return {
    contact: (viewer, did) =>
      ask(
        "/chat-door/contacts",
        { cmd: "contact", viewer: viewer.did, sessionRef: viewer.sessionRef, did },
        "localpart",
      ),
    name: (viewer, localpart) =>
      ask("/chat-door/names", { cmd: "name", viewer: viewer.did, sessionRef: viewer.sessionRef, localpart }, "name"),
  };
}
