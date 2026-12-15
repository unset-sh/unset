// sh.unset.plugin.notify as Core delivers it: under the plugin's title, limited to NOTICES_PER_HOUR from the plugin,
// then kept or dropped by the member's notification settings. A dropped notice is answered as sent, after the hourly
// count, so a plugin cannot learn the member's settings. With Valkey the notices sent are counted, so clearing the
// inbox does not reset the count; without it the inbox's own entries are.
import type { Did } from "../../domains/identity/index.ts";
import { notify } from "../../domains/notifications/notifications.ts";
import type { Choice } from "../../domains/notifications/settings.ts";
import type { NotificationStore } from "../../domains/notifications/store.ts";
import { type CoreOperations, NOTICES_PER_HOUR } from "../../domains/plugins/index.ts";
import type { Notification } from "../../domains/notifications/notifications.ts";

export type PluginNoticePorts = {
  readonly memberUser: (did: Did) => Promise<string | null>;
  readonly store: Pick<NotificationStore, "insert" | "insertUnder">;
  /** True while the plugin may send this member another notice this hour; counts the one asked for. */
  readonly limit?: (member: Did, plugin: string) => Promise<boolean>;
  readonly choose: (did: Did, notification: Pick<Notification, "reason" | "plugin">) => Promise<Choice>;
};

export function pluginNotices({ memberUser, store, limit, choose }: PluginNoticePorts): CoreOperations["notify"] {
  return async (member, plugin, notice) => {
    const userId = await memberUser(member);
    if (userId === null) return "no_inbox";
    let topic = notice.topic === undefined ? plugin.title : `${plugin.title} · ${notice.topic}`;
    while (topic.length > 64) topic = `${[...topic].slice(0, -2).join("")}…`;
    let inserted = false;
    const sent = await notify(
      {
        insert: async (notification) => {
          const choice = await choose(member, notification);
          const kept = { ...notification, counted: choice.badge };
          if (limit === undefined) {
            // shortcut: without Valkey the inbox's own rows are the count, and a muted notice adds none.
            inserted = choice.show ? await store.insertUnder(userId, kept, NOTICES_PER_HOUR, 1) : true;
          } else if (await limit(member, plugin.name)) {
            if (choice.show) await store.insert(userId, kept, undefined);
            inserted = true;
          }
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
      },
    );
    if (!sent.ok) throw new Error("plugin notice refused");
    return inserted ? "sent" : "rate_limited";
  };
}
