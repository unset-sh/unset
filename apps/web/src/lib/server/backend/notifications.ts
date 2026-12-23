import type { ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

type NotificationCodes = CodesOf<
  | Api["me"]["notifications"]["get"]
  | Api["me"]["notifications"]["seen"]["post"]
  | Api["me"]["notifications"]["dismissals"]["post"]
>;

const NOTIFICATIONS = {
  no_session: "login.session_ended",
  forbidden: "notifications.forbidden",
  authorization_unavailable: "notifications.unavailable",
  invalid_request: "http.bad_request",
  failed: "notifications.unavailable",
} as const satisfies Record<NotificationCodes, ErrorCode>;

type SettingsCodes = CodesOf<Api["me"]["notification-settings"]["get"] | Api["me"]["notification-settings"]["patch"]>;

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

export function createNotifications(client: BackendClient) {
  const { api, as } = client;

  const writes: Pick<
    AccountWrites,
    "markNotificationsSeen" | "dismissNotifications" | "setNotificationSettings" | "dismissNotificationsUpTo"
  > = {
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
  return {
    /** The caller's notifications, newest first, at most `limit`. `count`: how many are unseen, capped at 10. `more`: older ones exist. */
    notifications: (token: string, deadline: AbortSignal, limit: number) =>
      answer(
        () => api.me.notifications.get({ query: { limit }, ...as(token, deadline) }),
        NOTIFICATIONS,
        ({ data, count, cursor }) => ({ list: { entries: data, count, more: cursor !== undefined } }),
      ),

    /** The senders that may notify the caller, and whether each is shown and counted on the badge. */
    notificationSettings: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["notification-settings"].get(as(token, deadline)),
        SETTINGS,
        (data) => ({ sources: data.data }),
      ),
    ...writes,
  };
}
