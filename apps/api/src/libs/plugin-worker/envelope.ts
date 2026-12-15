// The plugin worker's session envelope (domains/plugins/worker-session.ts) on packages/chat-envelope: the worker signs
// it with its own Ed25519 key (kid `plugin-worker`), and the API checks it with the public half alone
// (PLUGIN_WORKER_PUBLIC_KEY), as it checks the chat door's. The body is exactly aud, jti and exp.
import { type KeyMap, signEnvelope, verifyEnvelope } from "@unset-sh/chat-envelope";
import { type ReadWorkerEnvelope, WORKER_KID, WORKER_SESSION_AUDIENCE } from "../../domains/plugins/worker-session.ts";

const LIFETIME_S = 60;
const FIELDS = "aud,exp,jti,kid";

/** The worker's raw Ed25519 public key, base64url, as the key map the API verifies with. */
export const workerKeys = async (raw: string): Promise<KeyMap> =>
  new Map([
    [WORKER_KID, await crypto.subtle.importKey("raw", Buffer.from(raw, "base64url"), "Ed25519", false, ["verify"])],
  ]);

/** Signature, audience, time, signer and fields; null for any refusal, whatever the reason. */
export function createWorkerEnvelopeReader(options: {
  readonly keys: KeyMap;
  readonly now?: () => Date;
}): ReadWorkerEnvelope {
  const now = options.now ?? (() => new Date());
  return async (envelope) => {
    try {
      const body = await verifyEnvelope(options.keys, envelope, WORKER_SESSION_AUDIENCE, now());
      if (body.kid !== WORKER_KID || Object.keys(body).sort().join() !== FIELDS) return null;
      return { jti: body.jti, exp: body.exp };
    } catch {
      return null;
    }
  };
}

/** A fresh envelope for one session, signed with the worker's key. */
export const signWorkerEnvelope = (key: CryptoKey, now: Date): Promise<string> =>
  signEnvelope(key, WORKER_KID, {
    aud: WORKER_SESSION_AUDIENCE,
    jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    exp: Math.floor(now.getTime() / 1000) + LIFETIME_S,
  });
