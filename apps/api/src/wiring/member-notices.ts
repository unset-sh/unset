// How an event about a member or a community reaches a member's notification list (graph.ts, communities.ts).
import type { Did } from "../domains/identity/index.ts";
import { type Notification, notify } from "../domains/notifications/notifications.ts";
import type { memberNotificationSettings } from "./notification-settings.ts";
import type { Stores } from "./stores.ts";

export type MemberNoticeDeps = Pick<Stores, "memberUser"> & {
  readonly settings: Pick<ReturnType<typeof memberNotificationSettings>, "choose">;
  readonly store: Pick<Stores["notificationStore"], "insertUnder">;
};

/**
 * Puts `notification` in `to`'s list as their settings have it: one entry a day for each reason and account, however
 * often it happens again. None once `to`, or the member it is about, was erased or that has begun.
 */
export const memberNotices =
  ({ memberUser, settings, store }: MemberNoticeDeps) =>
  async (to: Did, notification: Notification): Promise<void> => {
    const userId = await memberUser(to);
    if (userId === null) return;
    const members = notification.about === undefined ? [to] : [to, notification.about];
    await notify(
      {
        insert: async (checked) => {
          const choice = await settings.choose(to, checked);
          if (!choice.show) return;
          await store.insertUnder(userId, { ...checked, counted: choice.badge }, 1, 24, members);
        },
      },
      notification,
    );
  };
