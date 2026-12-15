// The plugin worker's routes (src/plugin-worker.ts, decision 9): the worker holds no shared secret, only a 10-minute
// token it opens with an envelope signed by its own key, and asks the API to raise the hourly events and to run each
// plugin it takes off the queue. Opening a session needs no member session: the envelope is the credential, as the
// chat door's are. Scheduling and running need the worker's token (`worker: true`); a run is still checked against
// the member's installation and OpenFGA (domains/plugins `runEvent`) before it starts. With no worker key or queue
// Valkey configured, every route answers `plugin_worker_off`.
import { Elysia } from "elysia";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { authz, type AuthzDeps, workerAuthz } from "../../server/http/route-guards.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../server/http/problem.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { PluginWorkerPort } from "./contracts.ts";
import {
  EventNotPending,
  EventUnknown,
  Queued,
  RunAnswer,
  RunBody,
  SessionBody,
  WorkerRefused,
  WorkerSession,
  WorkerUnavailable,
} from "./model.ts";

export type PluginWorkerDeps = AuthzDeps & {
  /** Undefined where PLUGIN_WORKER_PUBLIC_KEY, the queue Valkey or plugins are not configured. */
  readonly pluginWorker?: PluginWorkerPort | undefined;
  /** Failures the routes answer for: a reason word only, never a member, plugin or token. */
  readonly log?: Logger | undefined;
};

const unavailable: RunOutcome = { ok: false, error: "unavailable" };

/** The outcome without the plugin's own answer, which the worker has no use for. */
const endOf = (outcome: RunOutcome | null) =>
  outcome === null ? null : outcome.ok ? { ok: true as const } : { ok: false as const, error: outcome.error };

export function pluginWorkerRoutes({ sessions, authorizer, pluginWorker, log }: PluginWorkerDeps) {
  return new Elysia({ name: "plugin-worker" })
    .use(authz({ sessions, authorizer }))
    .use(workerAuthz(pluginWorker === undefined ? undefined : (token) => pluginWorker.check(token), log))
    .post(
      "/internal/plugin-worker/session",
      {
        // No member session: the worker's signed envelope is the credential.
        public: true,
        parse: "json",
        body: SessionBody,
        response: { 200: WorkerSession, 401: WorkerRefused, 403: UNTRUSTED_ORIGIN, 503: WorkerUnavailable, ...ALWAYS },
        detail: {
          summary: "Opens a plugin worker session",
          description:
            "The envelope is signed by the worker's key (kid `plugin-worker`, audience `plugin-worker-session`), lives " +
            "at most 60 seconds, is accepted once by its `jti`, and holds exactly `aud`, `jti` and `exp`. The answer is " +
            "an opaque token for `Authorization: Bearer` on the other plugin worker routes, living until `expiresAt` " +
            "(10 minutes). A refused envelope is `worker_refused`; the token store not answering is " +
            "`plugin_worker_unavailable`; no worker configured is `plugin_worker_off`.",
          tags: ["plugins"],
        },
      },
      async ({ body, status }) => {
        if (pluginWorker === undefined) return status(503, problem(503, "plugin_worker_off"));
        const opened = await pluginWorker.open(body.envelope);
        if (opened === "refused") return status(401, problem(401, "worker_refused"));
        if (opened === "unavailable") return status(503, problem(503, "plugin_worker_unavailable"));
        return { token: opened.token, expiresAt: opened.expiresAt.toISOString() };
      },
    )
    .post(
      "/internal/plugin-worker/schedule",
      {
        worker: true,
        response: { 200: Queued, 401: WorkerRefused, 403: UNTRUSTED_ORIGIN, 503: WorkerUnavailable, ...ALWAYS },
        detail: {
          summary: "Raises the hourly plugin event for each installation now due",
          description:
            "For the plugin worker, about once a minute. Each installation that granted the hourly event is queued " +
            "once an hour, however many workers ask; `queued` counts those newly queued.",
          tags: ["plugins"],
        },
      },
      async ({ status }) => {
        // The macro has already refused every request while no worker is configured.
        if (pluginWorker === undefined) return status(503, problem(503, "plugin_worker_off"));
        try {
          return { queued: await pluginWorker.schedule() };
        } catch {
          log?.warn("plugin.worker_run_failed", { reason: "schedule" });
          return status(503, problem(503, "plugin_worker_unavailable"));
        }
      },
    )
    .post(
      "/internal/plugin-worker/run",
      {
        worker: true,
        parse: "json",
        body: RunBody,
        response: {
          200: RunAnswer,
          401: WorkerRefused,
          403: UNTRUSTED_ORIGIN,
          404: EventUnknown,
          409: EventNotPending,
          503: WorkerUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "Runs a plugin for an event the plugin worker took off the queue",
          description:
            "The body names the delivery by its queue id only: the API reads the event (member, plugin, event and " +
            "input) from the queue itself, and runs it only while it is handed out and unfinished; otherwise " +
            "`event_unknown` or `event_not_pending`, which the worker finishes. It runs only while the member still " +
            "has the plugin installed and enabled with the event granted, and OpenFGA agrees; otherwise `outcome` is " +
            "null. The answer says how the run ended, never what the plugin answered. A run that could not start is " +
            "`unavailable`, which the worker retries.",
          tags: ["plugins"],
        },
      },
      async ({ body, status }) => {
        if (pluginWorker === undefined) return status(503, problem(503, "plugin_worker_off"));
        let held;
        try {
          held = await pluginWorker.held(body.id);
        } catch {
          log?.warn("plugin.worker_run_failed", { reason: "queue" });
          return status(503, problem(503, "plugin_worker_unavailable"));
        }
        if (held === "unknown") {
          log?.warn("plugin.event_gone");
          return status(404, problem(404, "event_unknown"));
        }
        if (held === "not_pending") return status(409, problem(409, "event_not_pending"));
        const outcome = await pluginWorker.runEvent(held).catch(() => {
          log?.warn("plugin.worker_run_failed", { reason: "run" });
          return unavailable;
        });
        return { outcome: endOf(outcome) };
      },
    );
}
