// The door's count listener, on the internal network only: Synapse's pusher posts a member's number, and the API reads
// it back and posts `end_sessions` and `erase`, each signed with its ticket key. No route takes a cookie. See docs/design.md.
import type { KeyMap } from "@unset-sh/chat-envelope";
import { problem } from "@unset-sh/server-kit";
import { Elysia, NotFound, ParseError, t, ValidationError } from "elysia";
import {
  type Browsers,
  type ChatServer,
  endSessions,
  readApiCommand,
  readEndSessions,
  readErase,
} from "./domain/browser.ts";
import type { Passkeys } from "./domain/passkey.ts";
import { type PushKeys, readNotification, recordCount } from "./domain/push.ts";
import { type Logger, problemType, underRequestId } from "./routes.ts";

export const NOTIFY_PATH = "/_matrix/push/v1/notify";
const Envelope = t.Object({ envelope: t.String({ maxLength: 4096 }) }, { additionalProperties: false });

export type CountDoorDeps = {
  readonly keys: PushKeys;
  /** The API's ticket key, as kid `api`. */
  readonly apiKeys: KeyMap;
  readonly browsers: Browsers;
  readonly passkeys: Pick<Passkeys, "list" | "forgetOne" | "forgetRetired">;
  readonly chat: ChatServer;
  readonly now: () => Date;
  readonly log: Logger;
};

export function createCountDoor(deps: CountDoorDeps) {
  return (
    new Elysia({ name: "chat-door-count" })
      .wrap(underRequestId)
      .mapResponse("global", problemType)
      .onRequest(({ set }) => {
        set.headers["cache-control"] = "no-store";
      })
      .onError("global", ValidationError, ({ status }) => status(400, problem(400, "malformed")))
      .onError("global", ParseError, ({ status }) => status(400, problem(400, "malformed")))
      .onError("global", NotFound, ({ status }) => status(404, problem(404, "not_found")))
      .onError("global", ({ error, status }) => {
        deps.log.logError(error);
        return status(503, problem(503, "unavailable"));
      })
      .onAfterResponse(({ route, set }) => {
        deps.log.info("http.request", {
          route: route ?? "/unmatched",
          status: typeof set.status === "number" ? set.status : 200,
        });
      })
      .post(NOTIFY_PATH, { parse: "json", body: t.Unknown() }, async ({ body, status }) => {
        const asked = readNotification(body);
        if (asked === null) return status(400, problem(400, "malformed"));
        return { rejected: await recordCount(deps.keys, asked.pushkeys, asked.unread) };
      })
      // Its jti is not burnt: the answer crosses this listener in plain HTTP, so whoever could replay the envelope within
      // its 60 s could read the answer anyway, and a burn would be a door write on every unset.sh page.
      .post("/count", { parse: "json", body: t.Partial(Envelope) }, async ({ body, status }) => {
        const asked =
          body.envelope === undefined ? null : await readApiCommand(deps.apiKeys, "count", body.envelope, deps.now());
        if (asked === null) return status(401, problem(401, "refused"));
        return { unread: await deps.keys.latest(asked.value) };
      })
      .post("/sessions/end", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const sessionRef = await readEndSessions(deps.apiKeys, deps.browsers, body.envelope, deps.now());
        if (sessionRef === null) return status(401, problem(401, "refused"));
        if ((await endSessions(deps, sessionRef)) === "unavailable") return status(503, problem(503, "unavailable"));
        return { ended: true };
      })
      // A member's chat passkeys for their Security settings; read-only, so not burnt, as /count.
      .post("/accounts/passkeys", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const asked = await readApiCommand(deps.apiKeys, "passkeys", body.envelope, deps.now());
        if (asked === null) return status(401, problem(401, "refused"));
        // The API's contract names no `rp`: an unset.sh passkey that unlocks lists as one more way in.
        const listed = await deps.passkeys.list(asked.value);
        return { data: listed.map(({ rp: _, ...passkey }) => passkey) };
      })
      // One passkey deleted from Security settings, after the API's own step-up check; `left` lets the API lower its
      // flag when the last one goes. A passkey that is not the member's is 404, as an unknown one.
      .post("/accounts/passkeys/forget", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const asked = await readApiCommand(deps.apiKeys, "forget_passkey", body.envelope, deps.now());
        if (asked === null || !(await deps.browsers.burn(asked.jti, asked.exp)))
          return status(401, problem(401, "refused"));
        const left = await deps.passkeys.forgetOne(asked.value, asked.fields.id ?? "");
        return left === null ? status(404, problem(404, "not_found")) : { left };
      })
      // The member's retired passkeys deleted with their message history, which their old keys opened.
      .post("/accounts/passkeys/forget-retired", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const asked = await readApiCommand(deps.apiKeys, "forget_retired", body.envelope, deps.now());
        if (asked === null || !(await deps.browsers.burn(asked.jti, asked.exp)))
          return status(401, problem(401, "refused"));
        await deps.passkeys.forgetRetired(asked.value);
        return { forgotten: true };
      })
      .post("/accounts/erase", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const localpart = await readErase(deps.apiKeys, deps.browsers, body.envelope, deps.now());
        if (localpart === null) return status(401, problem(401, "refused"));
        await deps.browsers.erase(localpart);
        return { erased: true };
      })
  );
}
