// The senders listed on Settings > Notifications, built from what can send: the account's security, people, and each
// plugin the member installed that holds the notify grant. A plugin without the grant leaves the list; its stored
// entry stays until the plugin is removed.
import type { Did } from "../../domains/identity/index.ts";
import {
  type Change,
  choiceFor,
  LOCKED,
  type NotificationSettings,
  pluginSource,
  type Settings,
} from "../../domains/notifications/settings.ts";
import type { NotificationSettingsPort, SourceView } from "./contracts.ts";

/** A plugin installed and enabled with the notify grant. */
export type NotifyingPlugin = { readonly name: string; readonly title: string };

export function createNotificationSettingsService(
  settings: Pick<NotificationSettings, "get" | "edit">,
  notifying: (did: Did) => Promise<readonly NotifyingPlugin[]>,
): NotificationSettingsPort {
  const viewsOf = (stored: Settings, plugins: readonly NotifyingPlugin[]): SourceView[] => [
    { source: LOCKED, locked: true, ...choiceFor(stored, LOCKED) },
    { source: "people", locked: false, ...choiceFor(stored, "people") },
    ...plugins.map((plugin) => ({
      source: pluginSource(plugin.name),
      locked: false,
      plugin,
      ...choiceFor(stored, pluginSource(plugin.name)),
    })),
  ];
  return {
    async list(did) {
      const [read, plugins] = await Promise.all([settings.get(did), notifying(did).catch(() => null)]);
      if (!read.ok) return read;
      if (plugins === null) return { ok: false, reason: "failed" };
      return { ok: true, sources: viewsOf(read.settings, plugins) };
    },
    async edit(did, changes: readonly Change[]) {
      const plugins = await notifying(did).catch(() => null);
      if (plugins === null) return { ok: false, reason: "failed" };
      const listed = new Set<string>(["people", ...plugins.map((plugin) => pluginSource(plugin.name))]);
      if (!changes.every((change) => listed.has(change.source))) return { ok: false, reason: "invalid_request" };
      const saved = await settings.edit(did, changes);
      return saved.ok ? { ok: true, sources: viewsOf(saved.settings, plugins) } : saved;
    },
  };
}
