// The chat door's process: its public listener on unset.cc (plain HTTP behind the edge, which ends TLS), its count
// listener on the one internal address Synapse may push to, and GET /health in plain HTTP on loopback for the image.
import { randomBytes } from "node:crypto";
import { createSealer } from "@unset-sh/seal";
import { bootOrExit } from "@unset-sh/server-kit";
import { SQL } from "bun";
import { configSchema } from "./config.ts";
import { createCountDoor, NOTIFY_PATH } from "./count.ts";
import { loadChatPage } from "./page.ts";
import { createDoor, createLogger } from "./routes.ts";
import { createStore } from "./store.ts";
import { createChatAdmin, createLookups, importSigningKey } from "./upstream.ts";

const config = bootOrExit(configSchema);
const log = createLogger({ service: "chat-door", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const pool = new SQL({
  adapter: "postgres",
  hostname: config.PG_HOST,
  port: config.PG_PORT,
  database: config.PG_DATABASE,
  username: config.PG_USER,
  password: config.PG_PASSWORD.reveal(),
  tls: config.PG_SSLMODE === "disable" ? false : { rejectUnauthorized: true },
  max: config.PG_POOL_MAX,
  connectionTimeout: 5,
  idleTimeout: 30,
  connection: { application_name: "chat-door" },
});
const store = createStore(pool, createSealer(config.SEAL_KEYRING));
const key = await importSigningKey(config.DOOR_SIGNING_KEY.reveal());
const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: tlsKey, CHAT_ADMIN_CA: adminCa, API_CA: apiCa } = config;
const tls = (ca: typeof adminCa) =>
  cert && tlsKey && ca ? { tls: { cert: cert.reveal(), key: tlsKey.reveal(), ca: ca.reveal() } } : {};
const apiKey = await crypto.subtle.importKey(
  "raw",
  Buffer.from(config.CHAT_TICKET_PUBLIC_KEY, "base64url"),
  "Ed25519",
  false,
  ["verify"],
);

const apiKeys = new Map([["api", apiKey]]);
const chatAdmin = createChatAdmin({ origin: new URL(config.CHAT_ADMIN_URL).origin, key, ...tls(adminCa) });
const now = () => new Date();

const door = createDoor({
  origin: config.PUBLIC_ORIGIN,
  webOrigin: config.WEB_ORIGIN,
  serverName: config.CHAT_SERVER_NAME,
  notifyUrl: `http://${config.COUNT_HOST}:${config.COUNT_PORT}${NOTIFY_PATH}`,
  page: loadChatPage(config.CHAT_PAGE_DIR, config.UNSET_ENV === "prod", config.WEB_ORIGIN),
  apiKeys,
  ...store,
  chatAdmin,
  lookups: createLookups({ origin: new URL(config.API_URL).origin, key, ...tls(apiCa) }),
  random: (bytes) => new Uint8Array(randomBytes(bytes)),
  now,
  log,
});

door.listen({ hostname: "0.0.0.0", port: config.LISTEN_PORT, maxRequestBodySize: 8192 });
createCountDoor({ keys: store.pushKeys, apiKeys, browsers: store.browsers, chatAdmin, now, log }).listen({
  hostname: config.COUNT_HOST,
  port: config.COUNT_PORT,
  maxRequestBodySize: 16_384,
});
Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  routes: { "/health": new Response("ok") },
  fetch: () => new Response(null, { status: 404 }),
});
