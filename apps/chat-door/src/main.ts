// The chat door's process: its public listener on unset.cc (plain HTTP behind the edge, which ends TLS), its count
// listener on the one internal address Synapse may push to, and GET /health in plain HTTP on loopback for the image.
import { randomBytes } from "node:crypto";
import { createSealer } from "@unset-sh/seal";
import { bootOrExit, connectionOf, onProcessEvents, probeAnswer, watchCertificate } from "@unset-sh/server-kit";
import { SQL } from "bun";
import { configSchema } from "./config.ts";
import { createCountDoor, NOTIFY_PATH } from "./count.ts";
import type { BrowserRow } from "./domain/browser.ts";
import { loadChatPage } from "./page.ts";
import { createDoor, createLogger, MAX_BODY_BYTES } from "./routes.ts";
import { createStore } from "./store.ts";
import { createLookups, createSignIn, importSigningKey } from "./upstream.ts";

const config = bootOrExit(configSchema);
const log = createLogger({ service: "chat-door", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const pool = new SQL({
  adapter: "postgres",
  ...connectionOf(config),
  max: config.PG_POOL_MAX,
  connectionTimeout: config.PG_CONNECT_TIMEOUT_S,
  idleTimeout: 30,
  connection: { application_name: "chat-door" },
});
const store = createStore(pool, createSealer(config.SEAL_KEYRING));
const key = await importSigningKey(config.DOOR_SIGNING_KEY.reveal());
const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: tlsKey, API_CA: apiCa } = config;
const apiTls =
  cert && tlsKey && apiCa ? { tls: { cert: cert.reveal(), key: tlsKey.reveal(), ca: apiCa.reveal() } } : {};
const apiKey = await crypto.subtle.importKey(
  "raw",
  Buffer.from(config.CHAT_TICKET_PUBLIC_KEY, "base64url"),
  "Ed25519",
  false,
  ["verify"],
);

const apiKeys = new Map([["api", apiKey]]);
const lookups = createLookups({ origin: new URL(config.API_URL).origin, key, ...apiTls });
// Synapse on the internal network `chat` signs browsers in; only the API's ticket can sign in to end a device.
const chat = {
  ...createSignIn({ origin: new URL(config.CHAT_SERVER_URL).origin, key }),
  endDevice: (row: BrowserRow) => lookups.endDevice(row, row.deviceId),
};
const now = () => new Date();

const door = createDoor({
  origin: config.PUBLIC_ORIGIN,
  webOrigin: config.WEB_ORIGIN,
  serverName: config.CHAT_SERVER_NAME,
  notifyUrl: `http://${config.COUNT_HOST}:${config.COUNT_PORT}${NOTIFY_PATH}`,
  page: loadChatPage(config.CHAT_PAGE_DIR, config.UNSET_ENV === "prod", config.WEB_ORIGIN),
  apiKeys,
  ...store,
  chat,
  lookups,
  rp: { origin: config.PUBLIC_ORIGIN, rpId: new URL(config.PUBLIC_ORIGIN).hostname },
  random: (bytes) => new Uint8Array(randomBytes(bytes)),
  now,
  log,
});

door.listen({ hostname: "0.0.0.0", port: config.LISTEN_PORT, maxRequestBodySize: MAX_BODY_BYTES });
const count = createCountDoor({
  keys: store.pushKeys,
  apiKeys,
  browsers: store.browsers,
  passkeys: store.passkeys,
  chat,
  now,
  log,
}).listen({
  hostname: config.COUNT_HOST,
  port: config.COUNT_PORT,
  maxRequestBodySize: 16_384,
});
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(() => Promise.resolve(true), cert?.reveal()),
});
const unwatch = cert && watchCertificate(cert.reveal(), (days) => log.warn("tls.cert_expiring", { count: days }));
onProcessEvents(log, async () => {
  if (unwatch) unwatch();
  await Promise.all([door.stop(), count.stop(), probe.stop()]);
  await pool.close();
});
