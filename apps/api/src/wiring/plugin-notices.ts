// sh.unset.plugin.notify as Core delivers it: under the plugin's title, limited to NOTICES_PER_HOUR from the plugin,
// then kept or dropped by the member's notification settings. A dropped notice is answered as sent, after the hourly
// count, so a plugin cannot learn the member's settings. Whether the plugin still may is asked last, and once more in
// the transaction that stores the notice, so one removed while its notice was on the way delivers nothing. With Valkey the notices sent are counted, so clearing the
// inbox does not reset the count; without it the inbox's own entries are.
import type { Did } from "../shared/identity/index.ts";
import { notify } from "../shared/notifications.ts";
import type { Choice } from "../modules/preferences/notification-settings/settings.ts";
import type { NotificationStore } from "../modules/notifications/store.ts";
import { type CoreOperations, NOTICES_PER_HOUR } from "../modules/plugins/broker.ts";
import type { Notification } from "../shared/notifications.ts";

export type PluginNoticePorts = {
  readonly memberUser: (did: Did) => Promise<string | null>;
  readonly store: Pick<NotificationStore, "insertPermitted">;
  /** True while the plugin may send this member another notice this hour; counts the one asked for. */
  readonly limit?: (member: Did, plugin: string) => Promise<boolean>;
  readonly choose: (did: Did, notification: Pick<Notification, "reason" | "plugin">) => Promise<Choice>;
};

export function pluginNotices({ memberUser, store, limit, choose }: PluginNoticePorts): CoreOperations["notify"] {
  return async (member, plugin, notice, { allowed, version, once }) => {
    const userId = await memberUser(member);
    if (userId === null) return "no_inbox";
    let topic = notice.topic === undefined ? plugin.title : `${plugin.title} · ${notice.topic}`;
    while (topic.length > 64) topic = `${[...topic].slice(0, -2).join("")}…`;
    let outcome: "sent" | "rate_limited" | "denied" = "rate_limited";
    const sent = await notify(
      {
        insert: async (notification) => {
          const choice = await choose(member, notification);
          if (limit !== undefined && !(await limit(member, plugin.name))) return;
          if (!(await allowed())) {
            outcome = "denied";
            return;
          }
          const kept = { ...notification, counted: choice.badge };
          // shortcut: without Valkey the inbox's own rows are the count, and a muted notice adds none.
          if (!choice.show) {
            outcome = "sent";
            return;
          }
          const stored = await store.insertPermitted(
            userId,
            kept,
            { did: member, plugin: plugin.name, operation: "sh.unset.plugin.notify", version },
            limit === undefined ? { limit: NOTICES_PER_HOUR, hours: 1 } : undefined,
          );
          outcome = stored === "inserted" ? "sent" : stored === "denied" ? "denied" : "rate_limited";
        },
      },
      {
        reason: "plugin",
        topic,
        text: notice.text,
        plugin: plugin.name,
        ...(notice.href === undefined ? {} : { place: notice.href }),
        // Keys are the plugin's own: another plugin's same key names another entry.
        // Without one, an event's notice is kept under its place in the event, so running the event again adds none.
        ...(notice.dedupeKey !== undefined
          ? { dedupeKey: `plugin/${plugin.name}/${notice.dedupeKey}` }
          : once !== undefined
            ? { dedupeKey: `event/${plugin.name}/${once}`, once: true }
            : {}),
      },
    );
    if (!sent.ok) throw new Error("plugin notice refused");
    return outcome;
  };
}
