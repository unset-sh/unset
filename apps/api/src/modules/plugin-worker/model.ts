// The plugin worker routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";

export const SessionBody = closed({ envelope: t.String({ minLength: 1, maxLength: 4096 }) });
export const WorkerSession = closed({
  token: t.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
  expiresAt: t.String({ format: "date-time" }),
});
export const Queued = closed({ queued: t.Integer({ minimum: 0 }) });
/** The queue's id of a delivery the worker took (a Valkey stream id): the API reads the event itself. */
export const RunBody = closed({ id: t.String({ pattern: "^[0-9]{1,20}-[0-9]{1,20}$" }) });
/** How the run ended, without the plugin's answer; null when the member no longer grants the event. */
export const RunAnswer = closed({
  outcome: t.Union([
    closed({ ok: t.Literal(true) }),
    closed({
      ok: t.Literal(false),
      error: t.UnionEnum(["failed", "timeout", "cancelled", "crashed", "protocol", "unavailable"]),
    }),
    t.Null(),
  ]),
});
/** The id names no queued event, or one not handed out or already finished: the worker finishes it. */
export const EventUnknown = Problem(404, ["event_unknown"]);
export const EventNotPending = Problem(409, ["event_not_pending"]);
export const WorkerRefused = Problem(401, ["worker_refused"]);
export const WorkerUnavailable = Problem(503, ["plugin_worker_off", "plugin_worker_unavailable"]);
