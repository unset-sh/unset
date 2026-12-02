// chat-admin's one route, POST /commands {envelope}. Its checks, in order: the envelope verifies (401), its signer may
// send its command (403), its fields are exactly the command's (400), its jti is new (409), the quota has room (429);
// then the command runs in MAS (503 when MAS fails). Each outcome is one log line naming the command, status and
// reason; never a localpart, device, session, token or jti.
import { EnvelopeError, type KeyMap, verifyEnvelope } from "@unset-sh/chat-envelope";
import { defineLogger } from "@unset-sh/server-kit";
import { Elysia, ParseError, t, ValidationError } from "elysia";
import { commandOf, type Quotas, run } from "./commands.ts";
import type { JtiStore } from "./jti.ts";
import type { Mas } from "./mas.ts";

export const AUDIENCE = "chat-admin";

export const createLogger = defineLogger(["command.done", "command.refused", "command.unavailable"], (error) =>
  error instanceof Error ? error.name : "unknown",
);
type Logger = ReturnType<typeof createLogger>;

export type ServerDeps = {
  readonly keys: KeyMap;
  readonly mas: Mas;
  readonly jti: JtiStore;
  readonly quotas: Quotas;
  readonly ttlSeconds: number;
  readonly now: () => number;
  readonly log: Logger;
};

const Code = t.Object({ code: t.String() });

export function createServer({ keys, mas, jti, quotas, ttlSeconds, now, log }: ServerDeps) {
  return new Elysia({ name: "chat-admin" })
    .onError("global", ValidationError, ({ status }) => status(400, { code: "malformed" }))
    .onError("global", ParseError, ({ status }) => status(400, { code: "malformed" }))
    .onError("global", ({ error, status }) => {
      log.logError(error);
      return status(500, { code: "failed" });
    })
    .post(
      "/commands",
      {
        body: t.Object({ envelope: t.String({ maxLength: 4096 }) }, { additionalProperties: false }),
        response: {
          200: t.Record(t.String(), t.Union([t.String(), t.Boolean()])),
          400: Code,
          401: Code,
          403: Code,
          409: Code,
          429: Code,
          503: Code,
        },
      },
      async ({ body, status }) => {
        const refuse = (code: 400 | 401 | 403 | 409 | 429, reason: string, job?: string) => {
          log.warn("command.refused", { status: code, reason, ...(job === undefined ? {} : { job }) });
          return status(code, { code: reason });
        };
        let verified;
        try {
          verified = await verifyEnvelope(keys, body.envelope, AUDIENCE, new Date(now()));
        } catch (error) {
          if (error instanceof EnvelopeError) return refuse(401, error.reason);
          throw error;
        }
        const command = commandOf(verified);
        if (command === "signer") return refuse(403, "signer", String(verified.cmd));
        if (command === "fields") return refuse(400, "fields");
        if (jti.burn(verified.jti, verified.exp)) return refuse(409, "replay", command.cmd);
        if (!quotas.spend(command, now())) return refuse(429, "quota", command.cmd);
        const outcome = await run(mas, command, ttlSeconds, now);
        if (outcome.kind === "unavailable") {
          log.error("command.unavailable", { job: command.cmd, status: 503, reason: outcome.reason });
          return status(503, { code: "unavailable" });
        }
        if (outcome.kind === "conflict") return refuse(409, outcome.code, command.cmd);
        log.info("command.done", { job: command.cmd, status: 200 });
        return outcome.body;
      },
    );
}
