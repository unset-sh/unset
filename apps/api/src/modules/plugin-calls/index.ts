// The plugin runner's calls to Core, on their own listener (server/http/serve.ts `servePluginCalls`): one route, no session.
// A call is admitted by its run token alone, presented as a bearer credential; the token names the plugin, the member
// and the operations granted when the run began (domains/plugins). Each call has a deadline, and a cap on calls in
// flight holds back a runner that floods the listener; each run's token also has a call budget.
import { Elysia, t } from "elysia";
import type { OperationResult, Plugins } from "../../domains/plugins/index.ts";
import { closed } from "../../server/http/schema.ts";

/** How long Core takes over one call before it answers `unavailable`. */
export const CALL_TIMEOUT_MS = 5_000;
/** Calls in flight on this listener, for every run together; past it a call answers `unavailable`. */
export const MAX_CALLS_IN_FLIGHT = 32;

const CallBody = closed({ operation: t.String({ minLength: 1, maxLength: 64 }), input: t.Unknown() });
const Result = t.Union([
  closed({ ok: t.Literal(true), value: t.Unknown() }),
  closed({
    ok: t.Literal(false),
    error: t.UnionEnum(["undeclared", "invalid", "denied", "not_found", "too_large", "rate_limited", "unavailable"]),
  }),
]);
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;

const unavailable: OperationResult = { ok: false, error: "unavailable" };
const denied: OperationResult = { ok: false, error: "denied" };

export function pluginCallRoutes(plugins: Pick<Plugins, "call">) {
  let inFlight = 0;
  return new Elysia({ name: "plugin-calls" }).post(
    "/plugin-calls",
    {
      parse: "json",
      body: CallBody,
      response: { 200: Result, 401: Result, 503: Result },
      detail: {
        summary: "A running plugin's call to Core",
        description:
          "For the plugin runner only, on its own listener. Authorization: Bearer <run token>. Answers the operation's " +
          "result, or why it was refused.",
        tags: ["plugins"],
      },
    },
    async ({ headers, body, status }) => {
      const token = BEARER.exec(headers.authorization ?? "")?.[1];
      if (token === undefined) return status(401, denied);
      if (inFlight >= MAX_CALLS_IN_FLIGHT) return status(503, unavailable);
      inFlight += 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<OperationResult>((resolve) => {
          timer = setTimeout(() => resolve(unavailable), CALL_TIMEOUT_MS);
        });
        return await Promise.race([plugins.call(token, body.operation, body.input).catch(() => unavailable), late]);
      } finally {
        clearTimeout(timer);
        inFlight -= 1;
      }
    },
  );
}
