// The caller's notification inbox: the newest entries, marking them seen, and dismissing them. Each route asks
// the authorizer before it acts. Looking (GET) changes nothing; opening the bell or the page is a separate POST.
import { Elysia, t } from "elysia";
import { authz } from "../../shared/http/route-guards.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import { PAGE_LIMIT } from "../../shared/notifications.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import type { SessionsPort } from "../session/contracts.ts";
import { DismissBody, NotificationList, NotificationQuery, NotificationRefused, SeenBody } from "./model.ts";
import type { NotificationsPort } from "./contracts.ts";

export type NotificationDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly notifications: NotificationsPort;
  readonly authorizer: Authorizer;
};

const bodyOf = (entry: {
  readonly id: string;
  readonly reason: string;
  readonly topic: string | null;
  readonly about: string | null;
  readonly name?: string;
  readonly community?: string;
  readonly text: string | null;
  readonly plugin: string | null;
  readonly place: string | null;
  readonly sentAt: Date;
  readonly seen: boolean;
  readonly own: boolean;
}) => ({
  id: entry.id,
  reason: entry.reason,
  topic: entry.topic,
  ...(entry.about === null ? {} : { member: entry.about }),
  ...(entry.name === undefined ? {} : { name: entry.name }),
  ...(entry.community === undefined ? {} : { community: entry.community }),
  text: entry.text,
  plugin: entry.plugin,
  place: entry.place,
  sentAt: entry.sentAt.toISOString(),
  seen: entry.seen,
  ...(entry.own ? { own: true as const } : {}),
});

export function plugin({ sessions, notifications, authorizer }: NotificationDeps) {
  return new Elysia({ name: "notifications" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/notifications",
      {
        authz: { resource: "account", action: "read_notifications", whileInactive: "own account" },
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
            "signed in. `filter` lists only what this browser has not seen, or one kind of sender. `cursor` is present " +
            "when older entries of that list exist beyond `limit`; pass it back as `?cursor=`, with the same `filter`, " +
            "for the next page. `count` is the badge: how many of all counted entries are not yet seen, capped at 10, " +
            "whichever the page lists. Senders the caller hides are left out. `waiting` " +
            "says that entries are held back because the caller's notification settings could not be read yet. " +
            "GET changes no entry.",
          tags: ["notifications"],
        },
      },
      async ({ request, query, status }) => {
        const result = await notifications.list(request.headers, query.limit ?? PAGE_LIMIT, query.cursor, query.filter);
        if (!result.ok) return status(401, problem(401, "no_session"));
        const { entries, count, next, waiting } = result.list;
        return {
          data: entries.map(bodyOf),
          count,
          ...(next === null ? {} : { cursor: next }),
          ...(waiting ? { waiting: true as const } : {}),
        };
      },
    )
    .post(
      "/me/notifications/seen",
      {
        authz: { resource: "account", action: "manage_notifications", whileInactive: "own account" },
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
            "Moves this browser's seen mark and the account's forward to `upTo`. A notice about the account's " +
            "security counts as seen only in the browser that marked it. An id this browser may not see marks " +
            "nothing. Sending it twice leaves the mark where it is.",
          tags: ["notifications"],
        },
      },
      async ({ request, body, status }) => {
        const result = await notifications.markSeen(request.headers, body.upTo);
        if (!result.ok && result.reason === "no_session") return status(401, problem(401, "no_session"));
        if (!result.ok) return status(422, problem(422, "invalid_request"));
        return status(204, undefined);
      },
    )
    .post(
      "/me/notifications/dismissals",
      {
        authz: { resource: "account", action: "manage_notifications", whileInactive: "own account" },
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
            "`ids` deletes those entries. `upTo` deletes every visible entry that arrived no later than that one, which " +
            "is the newest the page showed, so one sent after stays. An id that is gone, another member's, or one " +
            "this browser may not see deletes nothing. Sending either twice deletes nothing the second time. A notice " +
            "about the account's security goes for this browser alone and stays for the caller's others; one this " +
            "browser asked for itself (`own`) stays here too.",
          tags: ["notifications"],
        },
      },
      async ({ request, body, status }) => {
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
