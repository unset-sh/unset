// chat-admin's configuration, read once at boot through server-kit: a missing or invalid key refuses to start (exit
// 78) naming the key, never its value. The MAS client secret and the TLS files come only from `<KEY>_FILE`.
import { defineEntrypointConfig, int, optionalSecretFile, secretFile, str, url, withRule } from "@unset-sh/server-kit";

/** Mutual TLS, as the API's internal listener: all three files, or none where UNSET_ENV is dev or test. */
const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && (config.UNSET_ENV === "dev" || config.UNSET_ENV === "test"));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds);
/** A raw Ed25519 public key, base64url: 32 bytes are 43 characters. */
const publicKey = () => str({ pattern: /[A-Za-z0-9_-]{43}/ });

export const configSchema = defineEntrypointConfig("chat-admin", {
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8091 }),
  INTERNAL_TLS_CERT: tlsFile(),
  INTERNAL_TLS_KEY: tlsFile(),
  INTERNAL_TLS_CLIENT_CA: tlsFile(),
  /** MAS's `adminapi` listener and the one with `oauth` that issues the admin token (they may be the same). */
  MAS_ADMIN_URL: url({ protocols: ["http:", "https:"] }),
  MAS_TOKEN_URL: url({ protocols: ["http:", "https:"] }),
  /** The admin client MAS lists in `policy.data.admin_clients`; MAS client ids are ULIDs. */
  MAS_CLIENT_ID: str({ pattern: /[0-9A-HJKMNP-TV-Z]{26}/ }),
  MAS_CLIENT_SECRET: secretFile({ minBytes: 16 }),
  /** The public keys whose envelopes chat-admin accepts, as key ids `api` and `door` (commands.ts says which may sign
   * what). shortcut: one key per signer, so rotating one redeploys both sides; take a key list when keys rotate live. */
  CHAT_ADMIN_API_KEY: publicKey(),
  CHAT_ADMIN_DOOR_KEY: publicKey(),
  /** The API's ticket key (the door's CHAT_TICKET_PUBLIC_KEY): a mint carries the ticket, checked again here. */
  CHAT_TICKET_PUBLIC_KEY: publicKey(),
  /** How long a minted chat session lives; always sent to MAS. */
  CHAT_SESSION_TTL_SECONDS: int({ min: 300, max: 30 * 86_400, default: 86_400 }),
  /** The replay guard's file (jti.ts), on a volume only chat-admin mounts. */
  JTI_FILE: str({ pattern: /\/\S+/, default: "/var/lib/chat-admin/jti" }),
});
