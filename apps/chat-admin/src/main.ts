// chat-admin's process: the only holder of the MAS admin credential. It answers the API and the door over mutual TLS
// (plain loopback HTTP in dev and test only) and serves GET /health in plain HTTP on loopback for the image's check.
import { bootOrExit } from "@unset-sh/server-kit";
import { createQuotas } from "./commands.ts";
import { configSchema } from "./config.ts";
import { openJtiStore } from "./jti.ts";
import { createMas } from "./mas.ts";
import { createLogger, createServer } from "./server.ts";

const config = bootOrExit(configSchema);
const log = createLogger({ service: "chat-admin", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const publicKey = (raw: string) =>
  crypto.subtle.importKey("raw", Buffer.from(raw, "base64url"), "Ed25519", false, ["verify"]);
const keys = new Map([
  ["api", await publicKey(config.CHAT_ADMIN_API_KEY)],
  ["door", await publicKey(config.CHAT_ADMIN_DOOR_KEY)],
]);
const ticketKeys = new Map([["api", await publicKey(config.CHAT_TICKET_PUBLIC_KEY)]]);
const jti = openJtiStore(config.JTI_FILE, new Date());
setInterval(() => jti.compact(new Date()), 3_600_000).unref();
const mas = createMas({
  adminUrl: config.MAS_ADMIN_URL,
  tokenUrl: config.MAS_TOKEN_URL,
  clientId: config.MAS_CLIENT_ID,
  clientSecret: config.MAS_CLIENT_SECRET.reveal(),
});
const server = createServer({
  keys,
  ticketKeys,
  mas,
  jti,
  quotas: createQuotas(),
  ttlSeconds: config.CHAT_SESSION_TTL_SECONDS,
  now: Date.now,
  log,
});

const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: key, INTERNAL_TLS_CLIENT_CA: ca } = config;
server.listen(
  cert && key && ca
    ? {
        hostname: "0.0.0.0",
        port: config.LISTEN_PORT,
        maxRequestBodySize: 8192,
        // A caller must show a certificate from the client CA, or the handshake fails before any route.
        tls: { cert: cert.reveal(), key: key.reveal(), ca: ca.reveal(), requestCert: true, rejectUnauthorized: true },
      }
    : { hostname: "127.0.0.1", port: config.LISTEN_PORT, maxRequestBodySize: 8192 },
);
Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  routes: { "/health": new Response("ok") },
  fetch: () => new Response(null, { status: 404 }),
});
