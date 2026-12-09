// The plugin worker's routes (src/plugin-worker.ts, decision 9): the worker holds no shared secret, only a 10-minute
// token it opens with an envelope signed by its own key, and asks the API to raise the hourly events and to run each
// plugin it takes off the queue. Opening a session needs no member session: the envelope is the credential, as the
// chat door's are. Scheduling and running need the worker's token (`worker: true`); a run is still checked against
// the member's installation and OpenFGA (domains/plugins `runEvent`) before it starts. With no worker key or queue
// Valkey configured, every route answers `plugin_worker_off`.
import { Elysia } from "elysia";
import { isEvent } from "@unset-sh/plugin-contract";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { parseDid } from "../../domains/identity/index.ts";
import { authz, type AuthzDeps, workerAuthz } from "../../server/authz.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import type { PluginWorkerPort } from "./contracts.ts";
import { Queued, RunAnswer, RunBody, SessionBody, WorkerRefused, WorkerSession, WorkerUnavailable } from "./model.ts";

export type PluginWorkerDeps = AuthzDeps & {
  /** Undefined where PLUGIN_WORKER_PUBLIC_KEY, the queue Valkey or plugins are not configured. */
  readonly pluginWorker?: PluginWorkerPort | undefined;
};

const unavailable: RunOutcome = { ok: false, error: "unavailable" };

export function pluginWorkerRoutes({ sessions, authorizer, pluginWorker }: PluginWorkerDeps) {
  return new Elysia({ name: "plugin-worker" })
    .use(authz({ sessions, authorizer }))
    .use(workerAuthz(pluginWorker === undefined ? undefined : (token) => pluginWorker.check(token)))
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
        response: { 200: RunAnswer, 401: WorkerRefused, 403: UNTRUSTED_ORIGIN, 503: WorkerUnavailable, ...ALWAYS },
        detail: {
          summary: "Runs a plugin for an event the plugin worker took off the queue",
          description:
            "Runs only while the member still has the plugin installed and enabled with the event granted, and " +
            "OpenFGA agrees; otherwise `outcome` is null. A run that could not start is `unavailable`, which the " +
            "worker retries.",
          tags: ["plugins"],
        },
      },
      async ({ body, status }) => {
        if (pluginWorker === undefined) return status(503, problem(503, "plugin_worker_off"));
        const did = parseDid(body.did);
        if (did === null || !isEvent(body.event)) return status(422, problem(422, "invalid_request"));
        const outcome = await pluginWorker
          .runEvent({ did, plugin: body.plugin, event: body.event, input: body.input })
          .catch(() => unavailable);
        return { outcome };
      },
    );
}
