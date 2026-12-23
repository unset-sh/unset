// sh.unset.plugin.notify as Core delivers it: under the plugin's title, limited to NOTICES_PER_HOUR from the plugin,
// then kept or dropped by the member's notification settings. A dropped notice is answered as sent, after the hourly
// count, so a plugin cannot learn the member's settings. Whether the plugin still may is asked last, and once more in
// the transaction that stores the notice, so one removed while its notice was on the way delivers nothing. With Valkey the notices sent are counted, so clearing the
// inbox does not reset the count; without it the inbox's own entries are.
import type { Did } from "../shared/identity/index.ts";
import { notify } from "../shared/notifications.ts";
import type { NotificationSettings } from "../modules/preferences/notification-settings/settings.ts";
import type { NotificationStore } from "../modules/notifications/contracts.ts";
import { type CoreOperations, NOTICES_PER_HOUR } from "../modules/plugins/broker.ts";

export type PluginNoticePorts = {
  readonly memberUser: (did: Did) => Promise<string | null>;
  readonly store: Pick<NotificationStore, "insertPermitted">;
  /** True while the plugin may send this member another notice this hour; counts the one asked for. */
  readonly limit?: (member: Did, plugin: string) => Promise<boolean>;
  readonly wants: NotificationSettings["wants"];
};

export function pluginNotices({ memberUser, store, limit, wants }: PluginNoticePorts): CoreOperations["notify"] {
  return async (member, plugin, notice, { allowed, version, once }) => {
    const userId = await memberUser(member);
    if (userId === null) return "no_inbox";
    let topic = notice.topic === undefined ? plugin.title : `${plugin.title} · ${notice.topic}`;
    while (topic.length > 64) topic = `${[...topic].slice(0, -2).join("")}…`;
    let outcome: "sent" | "rate_limited" | "denied" = "rate_limited";
    const sent = await notify(
      {
        insert: async (notification) => {
          const wanted = await wants({ did: member, userId }, notification);
          if (limit !== undefined && !(await limit(member, plugin.name))) return;
          if (!(await allowed())) {
            outcome = "denied";
            return;
          }
          // shortcut: without Valkey the inbox's own rows are the count, and a muted notice adds none.
          // One for an event still goes to the store, which hides it and notes the event as told.
          if (!wanted && notification.sourceKey === undefined) {
            outcome = "sent";
            return;
          }
          const stored = await store.insertPermitted(
            userId,
            notification,
            { did: member, plugin: plugin.name, operation: "sh.unset.plugin.notify", version },
            limit === undefined ? { limit: NOTICES_PER_HOUR, hours: 1 } : undefined,
          );
          // Hidden meanwhile is answered as sent, like a notice hidden before.
          outcome = stored === "over_limit" ? "rate_limited" : stored === "denied" ? "denied" : "sent";
        },
      },
      {
        reason: "plugin",
        topic,
        text: notice.text,
        plugin: plugin.name,
        ...(notice.href === undefined ? {} : { place: notice.href }),
        // Keys are the plugin's own: another plugin's same key names another entry.
        ...(notice.dedupeKey === undefined ? {} : { dedupeKey: `plugin/${plugin.name}/${notice.dedupeKey}` }),
        // Its place in the event, so running the event again tells the member nothing twice.
        ...(once === undefined ? {} : { sourceKey: `${plugin.name}/${once}` }),
      },
    );
    if (!sent.ok) throw new Error("plugin notice refused");
    return outcome;
  };
}
