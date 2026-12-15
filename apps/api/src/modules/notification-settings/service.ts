// The senders listed on Settings > Notifications, built from what can send: the account's security, people, and each
// plugin the member installed that holds the notify grant. A plugin without the grant leaves the list; its stored
// entry stays until the plugin is removed.
import type { Did } from "../../domains/identity/index.ts";
import {
  type Change,
  choiceFor,
  communitySource,
  LOCKED,
  parseSource,
  type NotificationSettings,
  pluginSource,
  type Settings,
} from "../../domains/notifications/settings.ts";
import type { NotificationSettingsPort, SourceView } from "./contracts.ts";

/** A plugin installed and enabled with the notify grant. */
export type NotifyingPlugin = { readonly name: string; readonly title: string };

export type MemberCommunity = { readonly did: Did; readonly handle: string; readonly displayName?: string };

export function createNotificationSettingsService(
  settings: Pick<NotificationSettings, "get" | "edit">,
  notifying: (did: Did) => Promise<readonly NotifyingPlugin[]>,
  communitiesOf: (did: Did) => Promise<readonly MemberCommunity[] | null>,
): NotificationSettingsPort {
  /** Only communities a settings entry can name: a group DID outside the source pattern has no row of its own. */
  const communitiesFor = async (did: Did) => {
    const listed = await communitiesOf(did).catch(() => null);
    return listed?.filter((community) => parseSource(communitySource(community.did)) !== null) ?? null;
  };
  const viewsOf = (
    stored: Settings,
    plugins: readonly NotifyingPlugin[],
    communities: readonly MemberCommunity[] | null,
  ): SourceView[] => [
    { source: LOCKED, locked: true, ...choiceFor(stored, LOCKED) },
    { source: "people", locked: false, ...choiceFor(stored, "people") },
    { source: "communities", locked: false, ...choiceFor(stored, "communities") },
    ...(communities ?? []).map((community) => ({
      source: communitySource(community.did),
      locked: false,
      community,
      ...choiceFor(stored, communitySource(community.did)),
    })),
    ...plugins.map((plugin) => ({
      source: pluginSource(plugin.name),
      locked: false,
      plugin,
      ...choiceFor(stored, pluginSource(plugin.name)),
    })),
  ];
  return {
    async list(did) {
      const [read, plugins, communities] = await Promise.all([
        settings.get(did),
        notifying(did).catch(() => null),
        communitiesFor(did),
      ]);
      if (!read.ok) return read;
      if (plugins === null) return { ok: false, reason: "failed" };
      return { ok: true, sources: viewsOf(read.settings, plugins, communities) };
    },
    async edit(did, changes: readonly Change[]) {
      const [plugins, communities] = await Promise.all([notifying(did).catch(() => null), communitiesFor(did)]);
      if (plugins === null) return { ok: false, reason: "failed" };
      const listed = new Set<string>([
        "people",
        "communities",
        ...plugins.map((plugin) => pluginSource(plugin.name)),
        ...(communities ?? []).map((community) => communitySource(community.did)),
      ]);
      if (!changes.every((change) => listed.has(change.source))) return { ok: false, reason: "invalid_request" };
      const saved = await settings.edit(did, changes);
      return saved.ok ? { ok: true, sources: viewsOf(saved.settings, plugins, communities) } : saved;
    },
  };
}
