// The senders listed on Settings > Notifications, built from what can send: the account's security, people, and each
// plugin the member installed that holds the notify grant. A plugin without the grant leaves the list; its stored
// entry stays until the plugin is removed.
import type { Did } from "../../../shared/identity/index.ts";
import type { Change, Source } from "./contracts.ts";
import {
  choiceFor,
  communitySource,
  LOCKED,
  parseSource,
  type NotificationSettings,
  pluginSource,
  type Standing,
} from "./settings.ts";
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
    { settings: stored, saving }: Standing,
    plugins: readonly NotifyingPlugin[],
    communities: readonly MemberCommunity[] | null,
  ): SourceView[] => {
    const view = (source: Source) => ({
      source,
      locked: source === LOCKED,
      ...choiceFor(stored, source),
      ...(stored.has(source) ? { chosen: true as const } : {}),
      ...(saving.includes(source) ? { saving: true as const } : {}),
    });
    return [
      view(LOCKED),
      view("people"),
      view("communities"),
      ...(communities ?? []).map((community) => ({ ...view(communitySource(community.did)), community })),
      ...plugins.map((plugin) => ({ ...view(pluginSource(plugin.name)), plugin })),
    ];
  };
  const answered = (
    standing: Standing,
    plugins: readonly NotifyingPlugin[],
    communities: readonly MemberCommunity[] | null,
  ) => ({
    ok: true as const,
    sources: viewsOf(standing, plugins, communities),
    ...(standing.old === true ? { old: true as const } : {}),
  });
  return {
    async list(member) {
      const [read, plugins, communities] = await Promise.all([
        settings.get(member),
        notifying(member.did).catch(() => null),
        communitiesFor(member.did),
      ]);
      if (!read.ok) return read;
      if (plugins === null) return { ok: false, reason: "failed" };
      return answered(read, plugins, communities);
    },
    async edit(member, changes: readonly Change[]) {
      const [plugins, communities] = await Promise.all([
        notifying(member.did).catch(() => null),
        communitiesFor(member.did),
      ]);
      if (plugins === null) return { ok: false, reason: "failed" };
      const listed = new Set<string>([
        "people",
        "communities",
        ...plugins.map((plugin) => pluginSource(plugin.name)),
        ...(communities ?? []).map((community) => communitySource(community.did)),
      ]);
      if (!changes.every((change) => listed.has(change.source))) return { ok: false, reason: "invalid_request" };
      const saved = await settings.edit(member, changes);
      return saved.ok ? answered(saved, plugins, communities) : saved;
    },
  };
}
