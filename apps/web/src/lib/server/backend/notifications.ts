import type { ErrorCode } from "../../errors/index.ts";
import type { NotificationSourceChange } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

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
  settings_full: "notifications.settings_full",
  conflict: "notifications.settings_conflict",
} as const satisfies Record<SettingsCodes, ErrorCode>;

export function createNotifications(client: BackendClient) {
  const { api, as } = client;
  return {
    /** The caller's notifications, newest first, at most `limit`. `count`: how many are unseen, capped at 10. `more`: older ones exist. `heldBack`: some are held
     * back, as which senders the caller hides could not be read yet. */
    notifications: (token: string, deadline: AbortSignal, limit: number) =>
      answer(
        () => api.me.notifications.get({ query: { limit }, ...as(token, deadline) }),
        NOTIFICATIONS,
        ({ data, count, cursor, waiting }) => ({
          list: { entries: data, count, more: cursor !== undefined, heldBack: waiting === true },
        }),
      ),

    /** The senders that may notify the caller, and whether each is shown and counted on the badge. */
    notificationSettings: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me["notification-settings"].get(as(token, deadline)),
        SETTINGS,
        (data) => ({ sources: data.data, old: data.old === true }),
      ),

    /** Marks the inbox seen up to `upTo`. An id this browser may not see marks nothing. */
    markNotificationsSeen: (token: string, deadline: AbortSignal, upTo: string) =>
      answer(() => api.me.notifications.seen.post({ upTo }, as(token, deadline)), NOTIFICATIONS),

    /** Deletes the named entries this browser may see. */
    dismissNotifications: (token: string, deadline: AbortSignal, ids: readonly string[]) =>
      answer(() => api.me.notifications.dismissals.post({ ids: [...ids] }, as(token, deadline)), NOTIFICATIONS),

    /** Sets the given senders' choices and keeps the rest. */
    setNotificationSettings: (token: string, deadline: AbortSignal, changes: readonly NotificationSourceChange[]) =>
      answer(
        () => api.me["notification-settings"].patch({ changes: [...changes] }, as(token, deadline)),
        SETTINGS,
        (data) => ({ sources: data.data, old: data.old === true }),
      ),

    /** Deletes every visible entry that arrived no later than `upTo`. */
    dismissNotificationsUpTo: (token: string, deadline: AbortSignal, upTo: string) =>
      answer(() => api.me.notifications.dismissals.post({ upTo }, as(token, deadline)), NOTIFICATIONS),
  };
}
