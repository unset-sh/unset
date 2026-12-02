// The door's count listener (Undefined6799/unset ADRs 0094 and 0101 decision 2), on the internal network only: Synapse's
// pusher posts the member's number to the push gateway path, and the API reads it back by DID with `count`, signed with
// its ticket key (kid `api`, audience `chat-door`, exactly `cmd` and `did`), as `end_sessions` is. Synapse may push only
// to this listener's address (homeserver.yaml ip_range_whitelist), so it listens on that one address. The API also
// posts `end_sessions` here (POST /sessions/end), signed with its ticket key, when an unset.sh session ends. No route
// takes a cookie, and the public listener has none of them. When a member's unset.sh account is deleted, the API posts
// `erase` (POST /accounts/erase, exactly `cmd` and `localpart`), and the door deletes every row it keeps for them; their
// Matrix account is deactivated by the API, which ends its devices. Log lines carry the route template, method and status only.
//
// The notification as Synapse 1.165.0 sends it with format event_id_only and include_content false: `{ notification:
// { counts: { unread }, devices: [{ app_id, pushkey, ... }], ... } }`. The answer's `rejected` lists the pushkeys the
// gateway does not know, which Synapse then removes (Matrix spec v1.18 push gateway API, POST /_matrix/push/v1/notify).
import type { KeyMap } from "@unset-sh/chat-envelope";
import { Elysia, NotFound, ParseError, t, ValidationError } from "elysia";
import {
  type Browsers,
  type ChatServer,
  endSessions,
  readApiCommand,
  readEndSessions,
  readErase,
} from "./domain/browser.ts";
import { type PushKeys, readNotification, recordCount } from "./domain/push.ts";
import type { Logger } from "./routes.ts";

export const NOTIFY_PATH = "/_matrix/push/v1/notify";
const Envelope = t.Object({ envelope: t.String({ maxLength: 4096 }) }, { additionalProperties: false });

export type CountDoorDeps = {
  readonly keys: PushKeys;
  /** The API's ticket key, as kid `api`. */
  readonly apiKeys: KeyMap;
  readonly browsers: Browsers;
  readonly chat: ChatServer;
  readonly now: () => Date;
  readonly log: Logger;
};

export function createCountDoor(deps: CountDoorDeps) {
  return (
    new Elysia({ name: "chat-door-count" })
      .onRequest(({ set }) => {
        set.headers["cache-control"] = "no-store";
      })
      .onError("global", ValidationError, ({ status }) => status(400, { code: "malformed" }))
      .onError("global", ParseError, ({ status }) => status(400, { code: "malformed" }))
      .onError("global", NotFound, ({ status }) => status(404, { code: "not_found" }))
      .onError("global", ({ error, status }) => {
        deps.log.logError(error);
        return status(503, { code: "unavailable" });
      })
      .onAfterResponse(({ route, set }) => {
        deps.log.info("http.request", {
          route: route ?? "/unmatched",
          status: typeof set.status === "number" ? set.status : 200,
        });
      })
      .post(NOTIFY_PATH, { parse: "json", body: t.Unknown() }, async ({ body, status }) => {
        const asked = readNotification(body);
        if (asked === null) return status(400, { code: "malformed" });
        return { rejected: await recordCount(deps.keys, asked.pushkeys, asked.unread) };
      })
      // Its jti is not burnt: the answer crosses this listener in plain HTTP, so whoever could replay the envelope within
      // its 60 s could read the answer anyway, and a burn would be a door write on every unset.sh page.
      .post("/count", { parse: "json", body: t.Partial(Envelope) }, async ({ body, status }) => {
        const asked =
          body.envelope === undefined ? null : await readApiCommand(deps.apiKeys, "count", body.envelope, deps.now());
        if (asked === null) return status(401, { code: "refused" });
        return { unread: await deps.keys.latest(asked.value) };
      })
      .post("/sessions/end", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const sessionRef = await readEndSessions(deps.apiKeys, deps.browsers, body.envelope, deps.now());
        if (sessionRef === null) return status(401, { code: "refused" });
        if ((await endSessions(deps, sessionRef)) === "unavailable") return status(503, { code: "unavailable" });
        return { ended: true };
      })
      .post("/accounts/erase", { parse: "json", body: Envelope }, async ({ body, status }) => {
        const localpart = await readErase(deps.apiKeys, deps.browsers, body.envelope, deps.now());
        if (localpart === null) return status(401, { code: "refused" });
        await deps.browsers.erase(localpart);
        return { erased: true };
      })
  );
}
