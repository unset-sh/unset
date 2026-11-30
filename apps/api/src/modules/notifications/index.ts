// The caller's notification inbox: the newest entries, marking them seen, and dismissing them. Each route asks
// the authorizer before it acts. Looking (GET) changes nothing; opening the bell or the page is a separate POST.
import { Elysia, t } from "elysia";
import { type Authorizer, ownAccount, principalOf } from "../../domains/access/index.ts";
import { PAGE_LIMIT } from "../../domains/notifications/notifications.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import type { SessionsPort } from "../session/service.ts";
import { DismissBody, NotificationList, NotificationQuery, NotificationRefused, SeenBody } from "./model.ts";
import type { NotificationsPort } from "./service.ts";

export type NotificationDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly notifications: NotificationsPort;
  readonly authorizer: Authorizer;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const NOTIFICATION_ACCESS = {
  "GET /me/notifications": { resource: "account", action: "read_notifications" },
  "POST /me/notifications/seen": { resource: "account", action: "manage_notifications" },
  "POST /me/notifications/dismissals": { resource: "account", action: "manage_notifications" },
} as const;

const bodyOf = (entry: {
  readonly id: string;
  readonly reason: string;
  readonly topic: string | null;
  readonly sentAt: Date;
  readonly seen: boolean;
}) => ({
  id: entry.id,
  reason: entry.reason,
  topic: entry.topic,
  sentAt: entry.sentAt.toISOString(),
  seen: entry.seen,
});

export function notificationRoutes({ sessions, notifications, authorizer }: NotificationDeps) {
  async function allowed(headers: Headers, action: "read_notifications" | "manage_notifications") {
    const session = await sessions.current(headers);
    if (session === null) return "no_session" as const;
    const decision = await authorizer.may(principalOf(session), action, ownAccount(session.did));
    if (decision === "unavailable") return "authorization_unavailable" as const;
    if (decision === "deny") return "forbidden" as const;
    return session;
  }

  return new Elysia({ name: "notifications" })
    .get(
      "/me/notifications",
      {
        query: NotificationQuery,
        response: {
          200: NotificationList,
          401: NotificationRefused[401],
          403: NotificationRefused[403],
          503: NotificationRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's notifications, newest first",
          description:
            "Private server state for this browser's session. A sign-in alert is omitted from the browser that " +
            "signed in. `count` is how many of the read are not yet seen, capped at 10. `cursor` is present when " +
            "older entries exist beyond `limit`; pass it back as `?cursor=` for the next page. `count` describes the " +
            "entries read, so it is the badge only on the newest page. GET changes nothing.",
          tags: ["notifications"],
        },
      },
      async ({ request, query, status }) => {
        const session = await allowed(request.headers, "read_notifications");
        if (session === "no_session") return status(401, problem(401, "no_session"));
        if (session === "authorization_unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (session === "forbidden") return status(403, problem(403, "forbidden"));
        const result = await notifications.list(request.headers, query.limit ?? PAGE_LIMIT, query.cursor);
        if (!result.ok) return status(401, problem(401, "no_session"));
        const { entries, count, more } = result.list;
        const last = entries.at(-1);
        return {
          data: entries.map(bodyOf),
          count,
          ...(more && last !== undefined ? { cursor: last.id } : {}),
        };
      },
    )
    .post(
      "/me/notifications/seen",
      {
        parse: "json",
        body: SeenBody,
        response: {
          204: t.Undefined(),
          401: NotificationRefused[401],
          403: NotificationRefused[403],
          503: NotificationRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Mark the inbox seen up to one entry",
          description:
            "Moves this browser's seen mark, and the account mark for ordinary entries, forward to `upTo`. A " +
            "sign-in alert this browser may see is marked on its own row, so every browser counts it seen. An id " +
            "this browser may not see marks nothing. Sending it twice leaves the mark where it is.",
          tags: ["notifications"],
        },
      },
      async ({ request, body, status }) => {
        const session = await allowed(request.headers, "manage_notifications");
        if (session === "no_session") return status(401, problem(401, "no_session"));
        if (session === "authorization_unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (session === "forbidden") return status(403, problem(403, "forbidden"));
        const result = await notifications.markSeen(request.headers, body.upTo);
        if (!result.ok && result.reason === "no_session") return status(401, problem(401, "no_session"));
        if (!result.ok) return status(422, problem(422, "invalid_request"));
        return status(204, undefined);
      },
    )
    .post(
      "/me/notifications/dismissals",
      {
        parse: "json",
        body: DismissBody,
        response: {
          204: t.Undefined(),
          401: NotificationRefused[401],
          403: NotificationRefused[403],
          503: NotificationRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Dismiss notifications this browser may see",
          description:
            "`ids` deletes those entries. `upTo` deletes every visible entry sent no later than that one, which " +
            "is the newest the page showed, so one sent after stays. An id that is gone, another member's, or one " +
            "this browser may not see deletes nothing. Sending either twice deletes nothing the second time.",
          tags: ["notifications"],
        },
      },
      async ({ request, body, status }) => {
        const session = await allowed(request.headers, "manage_notifications");
        if (session === "no_session") return status(401, problem(401, "no_session"));
        if (session === "authorization_unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (session === "forbidden") return status(403, problem(403, "forbidden"));
        const result =
          "ids" in body
            ? await notifications.dismiss(request.headers, body.ids)
            : await notifications.dismissUpTo(request.headers, body.upTo);
        if (!result.ok && result.reason === "no_session") return status(401, problem(401, "no_session"));
        if (!result.ok) return status(422, problem(422, "invalid_request"));
        return status(204, undefined);
      },
    );
}
