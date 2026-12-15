// Fakes for the notification inbox and its settings.
import type { NotificationsPort } from "../../../modules/notifications/service.ts";
import type { InternalApiDeps } from "../internal-api.ts";
import { unused } from "./unused.ts";

export type NotificationOverrides = { notifications?: Partial<NotificationsPort> };

export const notificationDefaults = {
  notificationSettings: {
    list: unused("notificationSettings.list"),
    edit: unused("notificationSettings.edit"),
  },
} satisfies Partial<InternalApiDeps>;

export function notificationDeps(overrides: NotificationOverrides) {
  const notifications: NotificationsPort = {
    list: unused("notifications.list"),
    markSeen: unused("notifications.markSeen"),
    dismiss: unused("notifications.dismiss"),
    dismissUpTo: unused("notifications.dismissUpTo"),
    recordSignIn: unused("notifications.recordSignIn"),
    ...overrides.notifications,
  };
  return { notifications };
}
