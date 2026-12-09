// The plugin worker routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed, PluginOutcome } from "../../server/schema.ts";

export const SessionBody = closed({ envelope: t.String({ minLength: 1, maxLength: 4096 }) });
export const WorkerSession = closed({
  token: t.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
  expiresAt: t.String({ format: "date-time" }),
});
export const Queued = closed({ queued: t.Integer({ minimum: 0 }) });
export const RunBody = closed({
  did: t.String({ minLength: 1, maxLength: 2048 }),
  plugin: t.String({ pattern: "^[a-z][a-z0-9-]{1,39}$" }),
  event: t.String({ minLength: 1, maxLength: 317 }),
  input: t.Unknown(),
});
/** Null: the member no longer grants the event, or the plugin is gone. */
export const RunAnswer = closed({ outcome: t.Union([PluginOutcome, t.Null()]) });
export const WorkerRefused = Problem(401, ["worker_refused"]);
export const WorkerUnavailable = Problem(503, ["plugin_worker_off", "plugin_worker_unavailable"]);
