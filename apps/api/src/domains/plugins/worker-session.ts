// The plugin worker's session with the API (decision 9: the worker holds no shared secret). The worker signs a
// short envelope with its own Ed25519 key (kid `plugin-worker`, audience `plugin-worker-session`, at most 60 s, a unique
// jti); the API holds only the public half. Each accepted envelope is spent once and opens an opaque 32-byte token that
// lives 10 minutes, kept only as its SHA-256 under scope `plugin-worker`, so a copy of the store holds no usable token.
// A store that cannot answer is `unavailable`, never a pass.

export const WORKER_KID = "plugin-worker";
export const WORKER_SESSION_AUDIENCE = "plugin-worker-session";
export const WORKER_SCOPE = "plugin-worker";
export const WORKER_TOKEN_TTL_MS = 10 * 60_000;
/** The token's form: 32 random bytes, base64url without padding. */
export const WORKER_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** An envelope verified (signer, signature, audience, lifetime and fields): its jti and exp (epoch seconds). */
export type ReadWorkerEnvelope = (envelope: string) => Promise<{ readonly jti: string; readonly exp: number } | null>;

/** Each method throws when the store cannot answer. */
export type WorkerTokenStore = {
  /** Records `jti` for `ttlMs`; false when it was already recorded. */
  burn(jti: string, ttlMs: number): Promise<boolean>;
  put(hash: string, scope: string, ttlMs: number): Promise<void>;
  /** The scope a live token hash was issued with, or null. */
  scopeOf(hash: string): Promise<string | null>;
};

export type WorkerSessions = {
  open(envelope: string): Promise<{ readonly token: string; readonly expiresAt: Date } | "refused" | "unavailable">;
  check(token: string): Promise<"ok" | "refused" | "unavailable">;
};

const hashOf = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");
/** A jti is kept a little past its envelope's exp, which the verifier allows 5 s of clock skew around. */
const JTI_MARGIN_MS = 10_000;

export function createWorkerSessions(options: {
  readonly read: ReadWorkerEnvelope;
  readonly store: WorkerTokenStore;
  readonly now?: () => number;
}): WorkerSessions {
  const now = options.now ?? Date.now;
  return {
    async open(envelope) {
      const ask = await options.read(envelope);
      if (ask === null) return "refused";
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const at = now();
      try {
        if (!(await options.store.burn(ask.jti, Math.max(1, ask.exp * 1000 - at) + JTI_MARGIN_MS))) return "refused";
        await options.store.put(hashOf(token), WORKER_SCOPE, WORKER_TOKEN_TTL_MS);
      } catch {
        return "unavailable";
      }
      return { token, expiresAt: new Date(at + WORKER_TOKEN_TTL_MS) };
    },
    async check(token) {
      if (!WORKER_TOKEN.test(token)) return "refused";
      try {
        return (await options.store.scopeOf(hashOf(token))) === WORKER_SCOPE ? "ok" : "refused";
      } catch {
        return "unavailable";
      }
    },
  };
}
