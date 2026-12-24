// The narrow housekeeping the API runs, each a BullMQ job (libs/valkey/jobs.ts). At startup too, with or without the queue
// (cleanup.ts), and then hourly: old notifications, expired sessions with their grants and chat devices, grants a newer
// sign-in replaced, evidence past retention, sign-ups abandoned before the terms, users without an account, agents' expired tokens and plugin
// consents to settle with what is offered; daily, hashes of pictures nobody looked at for a year; every five minutes,
// erasures that stopped part-way. Only by the queue: expired OAuth state, old leases and what plugins left of erased
// members, hourly, and community grants still to revoke, every minute. Reads enforce each expiry without them.
import {
  createAccountlessSweep,
  createAgentTokenSweep,
  createErasureRetry,
  createSessionSweep,
  createSignUpSweep,
} from "../libs/auth/index.ts";
import { sweepLeases } from "../libs/postgres/work-lease.ts";
import { warnOf } from "../shared/log/index.ts";
import { startCleanup } from "./cleanup.ts";
import type { AuthWiring } from "./auth.ts";
import { createGrantRevocation } from "../libs/atproto/group-host/revoke.ts";
import type { Communities } from "./communities.ts";
import { wireFounderEnds } from "./founder-ends.ts";
import { wireGrantEnds } from "./group-grant-ends.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePluginLeftovers } from "./plugin-leftovers.ts";
import type { PluginWiring } from "./plugins.ts";
import { wireEvidenceReports } from "./evidence-reports.ts";
import type { Stores } from "./stores.ts";
import type { Uploads } from "./uploads.ts";

const HOURLY = "0 * * * *";
const DAILY = "20 4 * * *";
const EVERY_FIVE_MINUTES = "*/5 * * * *";

/** How long a match may wait for its report before the hourly pass warns. */
const UNREPORTED_WARN_S = 60 * 60;

/** How long an ended session waits for a door that is not configured: 30 days. */
const SESSION_END_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export function wireHousekeeping(
  { log, pool, authDatabase, stateStore, notificationStore, liveGrants, client, groupGrantEnds }: Stores,
  { evidenceStore, evidenceReports }: Uploads,
  { sessionEnds, sessionEndStore, chatAccountMaker }: ChatAccounts,
  { grant, eraseUser, erasedMembers }: AuthWiring,
  { storedValues, settleConsents }: PluginWiring,
  { groupFounders, communityMembership }: Pick<Communities, "groupFounders" | "communityMembership">,
  sweepPictureHashes: (options?: { readonly signal?: AbortSignal }) => Promise<number>,
  jobs: JobsWiring,
) {
  if (jobs !== undefined) wirePluginLeftovers({ log, erased: erasedMembers, storedValues }, jobs);
  if (jobs !== undefined) {
    const revoke = createGrantRevocation(client);
    wireGrantEnds({ log, ends: groupGrantEnds, revoke, standing: communityMembership?.standing }, jobs);
  }
  if (jobs !== undefined && groupFounders !== undefined) wireFounderEnds({ log, founders: groupFounders }, jobs);
  if (jobs !== undefined && evidenceReports !== undefined) wireEvidenceReports(evidenceReports, jobs);
  jobs?.start({
    name: "oauth-state",
    sweeps: [{ id: "expired", cron: HOURLY }],
    timeoutMs: 5_000,
    run: async (_id, signal) => {
      const from = performance.now();
      const count = await stateStore.sweep({ signal });
      log.info("oauth.state_sweep_done", { count, ms: Math.round(performance.now() - from) });
    },
  });
  jobs?.start({
    name: "work-lease",
    sweeps: [{ id: "unused", cron: HOURLY }],
    timeoutMs: 10_000,
    run: async (_id, signal) => {
      const from = performance.now();
      const count = await sweepLeases(pool, signal);
      log.info("lease.sweep_done", { count, ms: Math.round(performance.now() - from) });
    },
  });
  const cleanups = [
    startCleanup({
      // A package waiting over 7 days for a moderator is warned about, never destroyed by age.
      // One whose report was never taken is named each hour, for the last time in the pass that may destroy it.
      sweep: async () => {
        const { count, oldestS } = await evidenceStore.unreported();
        if (oldestS > UNREPORTED_WARN_S) log.warn("evidence.unreported", { count, reason: "overdue" });
        const destroyed = await evidenceStore.expire();
        const stale = await evidenceStore.stale();
        if (stale > 0) log.warn("evidence.review_stale", { count: stale });
        return destroyed;
      },
      log,
      events: { done: "evidence.sweep_done", failed: "evidence.sweep_failed" },
      job: { jobs, name: "evidence", cron: HOURLY },
    }),
    startCleanup({
      sweep: (options) => notificationStore.sweep(options),
      log,
      events: { done: "notification.sweep_done", failed: "notification.sweep_failed" },
      job: { jobs, name: "notifications", cron: HOURLY },
    }),
    startCleanup({
      sweep: sweepPictureHashes,
      log,
      events: { done: "image.hash_sweep_done", failed: "image.hash_sweep_failed" },
      job: { jobs, name: "picture-hashes", cron: DAILY },
      timeoutMs: 30_000,
    }),
    startCleanup({
      sweep: createErasureRetry({ database: authDatabase, eraseUser, erased: erasedMembers, log }),
      log,
      events: { done: "account.erasure_retried", failed: "account.erasure_retry_failed" },
      job: { jobs, name: "erasures", cron: EVERY_FIVE_MINUTES },
      timeoutMs: 60_000,
    }),
    // Sign-ups that never agreed to the terms and have not signed in for 30 days are queued for the erasure retry.
    startCleanup({
      sweep: createSignUpSweep({ database: authDatabase, erased: erasedMembers }),
      log,
      events: { done: "account.signup_abandoned", failed: "account.signup_sweep_failed" },
      job: { jobs, name: "abandoned-sign-ups", cron: HOURLY },
      timeoutMs: 60_000,
    }),
    startCleanup({
      sweep: createAccountlessSweep({ database: authDatabase, erased: erasedMembers }),
      log,
      events: { done: "account.accountless_deleted", failed: "account.accountless_sweep_failed" },
      job: { jobs, name: "accountless-users", cron: HOURLY },
      timeoutMs: 30_000,
    }),
    startCleanup({
      sweep: (options) => grant.endReplaced(options?.signal ?? AbortSignal.timeout(30_000)),
      log,
      events: { done: "oauth.replaced_sweep_done", failed: "oauth.replaced_sweep_failed" },
      job: { jobs, name: "replaced-grants", cron: HOURLY },
      timeoutMs: 30_000,
    }),
    startCleanup({
      sweep: createAgentTokenSweep(authDatabase),
      log,
      events: { done: "agents.token_sweep_done", failed: "agents.token_sweep_failed" },
      job: { jobs, name: "agent-tokens", cron: HOURLY },
    }),
  ];
  // At startup too: the plugins Core offers change with a deployment.
  if (settleConsents !== undefined)
    cleanups.push(
      startCleanup({
        sweep: settleConsents,
        log,
        events: { done: "plugin.consents_settled", failed: "plugin.consents_not_settled" },
        // It asks members' data servers too.
        timeoutMs: 60_000,
        job: { jobs, name: "plugin-consents", cron: HOURLY },
      }),
    );
  // Each grant it ends is a revoke call to the member's PDS, so a run may take longer than a single statement.
  const sessionSweep = createSessionSweep(authDatabase, grant, liveGrants, log);
  cleanups.push(
    startCleanup({
      // The chat devices of ended sessions are part of what a session leaves behind: the sweep sends the queued ones,
      // and retries the chat accounts drawn at sign-up whose Matrix user is not made yet. Without a door, ended
      // sessions older than SESSION_END_KEEP_MS are dropped.
      sweep: async (options) => {
        const [swept, ended, made] = await Promise.all([
          sessionSweep(options),
          sessionEnds?.sweep(options) ?? sessionEndStore.forgetBefore(new Date(Date.now() - SESSION_END_KEEP_MS)),
          chatAccountMaker?.sweep(options) ?? 0,
        ]);
        return swept + ended + made;
      },
      log,
      events: { done: "session.sweep_done", failed: "session.sweep_failed" },
      job: { jobs, name: "sessions", cron: HOURLY },
      timeoutMs: 60_000,
    }),
  );
  return {
    stop: () => Promise.all(cleanups.map((cleanup) => cleanup.stop())),
    /** How long the oldest match has waited for its report to be taken; undefined when Postgres does not say. */
    evidenceUnreportedS: () =>
      evidenceStore.unreported().then(({ oldestS }) => oldestS, warnOf(log, "evidence.unreported_unread")),
    /** Community grants kept past their 24 hours; undefined when Postgres does not say. */
    grantsOverdue: () => groupGrantEnds.overdue().catch(warnOf(log, "community.overdue_unread")),
    /** Erased members whose plugins' leftovers are not cleaned a week on; undefined when Postgres does not say. */
    leftoversOverdue: () => erasedMembers.overdue().catch(warnOf(log, "plugin.overdue_unread")),
  };
}
