import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts, NotificationPage } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type NotificationMethods =
  | "notifications"
  | "markNotificationsSeen"
  | "dismissNotifications"
  | "dismissNotificationsUpTo"
  | "notificationSettings"
  | "setNotificationSettings";

type NotificationCodes =
  | CodesOf<Api["me"]["notifications"]["get"]>
  | CodesOf<Api["me"]["notifications"]["seen"]["post"]>
  | CodesOf<Api["me"]["notifications"]["dismissals"]["post"]>;

const NOTIFICATIONS = {
  no_session: "login.session_ended",
  forbidden: "notifications.forbidden",
  authorization_unavailable: "notifications.unavailable",
  invalid_request: "http.bad_request",
  failed: "notifications.unavailable",
} as const satisfies Record<NotificationCodes, ErrorCode>;

type SettingsCodes =
  CodesOf<Api["me"]["notification-settings"]["get"]> | CodesOf<Api["me"]["notification-settings"]["patch"]>;

const SETTINGS = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "notifications.renew_sign_in",
  forbidden: "notifications.forbidden",
  authorization_unavailable: "notifications.unavailable",
  pds_unreachable: "profile.pds_unavailable",
  failed: "notifications.unavailable",
  invalid_request: "http.bad_request",
  conflict: "notifications.settings_conflict",
} as const satisfies Record<SettingsCodes, ErrorCode>;

export function createNotifications(client: BackendClient): Pick<Accounts, NotificationMethods> {
  const { api, as } = client;

  return {
    notifications: (token, deadline, limit) =>
      call(async () => {
        const result = await api.me.notifications.get({
          query: { limit },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        const entries = result.data.data.map((entry) => ({
          id: entry.id,
          reason: entry.reason,
          topic: entry.topic,
          text: entry.text,
          plugin: entry.plugin,
          place: entry.place,
          sentAt: entry.sentAt,
          seen: entry.seen,
        }));
        return {
          ok: true,
          list: {
            entries,
            count: result.data.count,
            more: result.data.cursor !== undefined,
          } satisfies NotificationPage,
        };
      }),

    markNotificationsSeen: (token, deadline, upTo) =>
      call(async () => {
        const result = await api.me.notifications.seen.post({ upTo }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),

    dismissNotifications: (token, deadline, ids) =>
      call(async () => {
        const result = await api.me.notifications.dismissals.post({ ids: [...ids] }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),

    notificationSettings: (token, deadline) =>
      call(async () => {
        const result = await api.me["notification-settings"].get(as(token, deadline));
        if (result.error) return mapped(result.error, SETTINGS);
        return { ok: true, sources: result.data.data };
      }),

    setNotificationSettings: (token, deadline, changes) =>
      call(async () => {
        const result = await api.me["notification-settings"].patch({ changes: [...changes] }, as(token, deadline));
        if (result.error) return mapped(result.error, SETTINGS);
        return { ok: true, sources: result.data.data };
      }),

    dismissNotificationsUpTo: (token, deadline, upTo) =>
      call(async () => {
        const result = await api.me.notifications.dismissals.post({ upTo }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),
  };
}
