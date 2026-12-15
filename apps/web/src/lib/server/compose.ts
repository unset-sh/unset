// The web process's composition root: the logger, the
// rate limiter, health and the member's account over backend.
// Built once by the `init` hook (hooks.server.ts), before server.ts listens.
import { watchCertificate } from "@unset-sh/server-kit";
import { dev } from "$app/env";
import type { Accounts } from "./accounts/index.ts";
import { createAgentLane } from "./agents/lane.ts";
import { createBackendAccounts } from "./backend/accounts.ts";
import { createAgentForwarder } from "./backend/agents.ts";
import { createBackendClient } from "./backend/client.ts";
import { createClientIpResolver, createHealth, createRateLimiter } from "./http/index.ts";
import { ceilingsOf, createLimiter, type Limiter, type SharedBuckets } from "./http/limits/shared-limit.ts";
import { policiesFor } from "./http/limits/policies.ts";
import { ROUTES } from "./http/route-table.ts";
import { createLogger, type Logger } from "./log/index.ts";
import { sharedReads } from "./shared-reads.ts";
import { timedCalls } from "./timing.ts";
import { requestLocals } from "./request.ts";
import { config, publishAgentLane, shutdown } from "./runtime.ts";
import { createSessionCache, type SessionCache } from "./sign-in/session-cache.ts";

/** How often idle rate-limit buckets are swept. */
const SWEEP_MS = 10_000;
/** Session answers kept at once; past it the oldest is read again on its next use. */
const SESSION_CACHE_ENTRIES = 10_000;
/** A warning that repeats (the store down, an untrusted peer) is logged at most this often. */
const REPEAT_LOG_MS = 60_000;

export type Services = {
  readonly log: Logger;
  readonly limiter: Limiter;
  readonly health: ReturnType<typeof createHealth>;
  readonly accounts: Accounts;
  readonly sessions: SessionCache;
  /**
   * The address a sign-in from this request keeps, or null. Only in header mode: in socket mode the peer is the
   * proxy, whose address names no one.
   */
  readonly signInAddress: (headers: Headers, peer: string | undefined) => string | null;
};

const requestId = () => requestLocals()?.reqId;

function build(sharedBuckets: SharedBuckets | undefined): Services {
  const log: Logger = createLogger({
    service: "web",
    commit: config.UNSET_COMMIT,
    env: config.UNSET_ENV,
    routeIds: new Set(Object.keys(ROUTES)),
    requestId,
  });
  const table = policiesFor(config.TRUSTED_PROXY_MODE);
  const local = (policies: typeof table) =>
    createRateLimiter(policies, {
      maxKeys: config.RATE_LIMIT_MAX_KEYS,
      onError: () => log.error("ratelimit.error", {}),
    });
  let downLoggedAt = Number.NEGATIVE_INFINITY;
  let untrustedLoggedAt = Number.NEGATIVE_INFINITY;
  const rateKey = config.RATE_LIMIT_KEY;
  const limiter = createLimiter(table, {
    local: local(table),
    ceilings: local(ceilingsOf(table)),
    ...(sharedBuckets && rateKey
      ? { shared: { buckets: sharedBuckets, key: Buffer.from(rateKey.reveal(), "utf8") } }
      : {}),
    onSharedDown: () => {
      if (performance.now() - downLoggedAt < REPEAT_LOG_MS) return;
      downLoggedAt = performance.now();
      log.warn("ratelimit.shared_unavailable", {});
    },
  });
  const sweeper = setInterval(() => limiter.sweep(), SWEEP_MS);
  sweeper.unref();
  // Nothing web depends on is checked yet: ready once it serves, 503 once it drains.
  const health = createHealth({ checks: [], now: () => performance.now() });
  health.setState("running");
  shutdown.draining.push(() => health.setState("draining"));
  shutdown.close.push(() => Promise.resolve(clearInterval(sweeper)));
  // Backend's own readiness is not web's: a page that needs it answers service.unavailable while it is down.
  // config/web.ts holds all three files for an https backend and none for plain http (dev and test only).
  const { BACKEND_TLS_CERT: cert, BACKEND_TLS_KEY: key, BACKEND_TLS_CA: ca } = config;
  const tls = cert && key && ca ? { cert: cert.reveal(), key: key.reveal(), ca: ca.reveal() } : undefined;
  const backend = { url: config.BACKEND_URL, requestId, ...(tls ? { tls } : {}) };
  if (tls) {
    const unwatch = watchCertificate(tls.cert, (count) => log.warn("tls.cert_expiring", { count }));
    shutdown.close.push(() => Promise.resolve(unwatch()));
  }
  // Reads a page's layout and helpers both make: the setup roadmap and home each read the profile, the shell and the
  // roadmap each read the chat setup.
  const accounts = sharedReads(timedCalls(createBackendAccounts(backend)), [
    "profile",
    "chatSetup",
    "visibility",
    "confirmMethods",
  ]);
  publishAgentLane(
    createAgentLane({
      forward: createAgentForwarder(createBackendClient(backend)),
      limiter,
      clientIp: createClientIpResolver(config, () => {
        if (performance.now() - untrustedLoggedAt < REPEAT_LOG_MS) return;
        untrustedLoggedAt = performance.now();
        log.warn("proxy.untrusted_peer", {});
      }),
      deadlineMs: config.REQUEST_DEADLINE_MS,
    }),
  );
  const sessions = createSessionCache({ freshMs: config.SESSION_FRESH_MS, maxEntries: SESSION_CACHE_ENTRIES });
  const clientIp = createClientIpResolver(config, () => undefined);
  const signInAddress = (headers: Headers, peer: string | undefined) =>
    config.TRUSTED_PROXY_MODE === "header" ? (clientIp(headers, peer)?.signInAddress() ?? null) : null;
  return { log, limiter, health, accounts, sessions, signInAddress };
}

/**
 * The shared rate-limit store (config/web.ts VALKEY_URL), over Bun's own client, which Vite's dev server cannot load,
 * so `vite dev` has none. Its first connection gets VALKEY_TIMEOUT_MS; a store that is down never stops the start: the
 * gate limits from process memory until it answers.
 */
async function valkeyBuckets(): Promise<SharedBuckets | undefined> {
  const { VALKEY_URL: url, VALKEY_PASSWORD: password, VALKEY_TLS_CA: ca } = config;
  if (dev || url === undefined || password === undefined) return undefined;
  const { createValkeyBuckets } = await import("./valkey/buckets.ts");
  const valkey = createValkeyBuckets({
    url,
    username: config.VALKEY_USER,
    password: password.reveal(),
    ...(ca ? { ca: ca.reveal() } : {}),
    timeoutMs: config.VALKEY_TIMEOUT_MS,
  });
  await valkey.ready();
  shutdown.close.push(() => Promise.resolve(valkey.close()));
  return valkey;
}

let built: Services | undefined;

/** Builds every service once; the `init` hook awaits it, so a failure stops the process before it listens. */
export async function startServices(): Promise<void> {
  built ??= build(await valkeyBuckets());
}

/** The built services. Only after `startServices`; a call before it is a wiring bug, refused loudly. */
export const services = (): Services => {
  if (built === undefined) throw new Error("services: used before the init hook built them");
  return built;
};
