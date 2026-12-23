// How an event about a member or a community reaches a member's notification list (graph.ts, communities.ts).
import type { Did } from "../shared/identity/index.ts";
import { type Notification, notify } from "../shared/notifications.ts";
import type { memberNotificationSettings } from "./notification-settings.ts";
import type { Stores } from "./stores.ts";

export type MemberNoticeDeps = Pick<Stores, "memberUser"> & {
  readonly settings: Pick<ReturnType<typeof memberNotificationSettings>, "wants">;
  readonly store: Pick<Stores["notificationStore"], "insertUnder">;
};

/**
 * Puts `notification` in `to`'s list as their settings have it: one entry a day for each reason and account, however
 * often it happens again. One with a `sourceKey` is told of once, whatever the member did with its entry, and goes to the
 * store also when its sender is hidden, which notes it as told. None once `to`, or the member it is about, was erased or that has begun.
 */
export const memberNotices =
  ({ memberUser, settings, store }: MemberNoticeDeps) =>
  async (to: Did, notification: Notification): Promise<void> => {
    const userId = await memberUser(to);
    if (userId === null) return;
    const members = notification.about === undefined ? [to] : [to, notification.about];
    const sent = await notify(
      {
        insert: async (checked) => {
          if ((await settings.wants({ did: to, userId }, checked)) || checked.sourceKey !== undefined)
            await store.insertUnder(userId, checked, 1, 24, members);
        },
      },
      notification,
    );
    if (!sent.ok) throw new Error(`notification.${notification.reason}_refused`);
  };
