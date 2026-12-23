// Plugins run in the plugin runner, from packages in RustFS read with the API's read-only key; all of it or none. Their
// stored values sit in the same RustFS behind the API's own key to bucket plugin-data.
import { type AccountUser, type Did, parseDid } from "../shared/identity/index.ts";
import { ASKS_FOR_PLUGIN_SPACES } from "../libs/atproto/oauth/scopes.ts";
import { createPluginSpaces } from "../libs/atproto/pds/plugin-spaces.ts";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createPluginData, pluginDataPolicy } from "../libs/plugin-data/index.ts";
import { APPROVED_PLUGINS, readPluginBundle } from "../libs/plugin-bundle/index.ts";
import { createPluginRunner } from "../libs/plugin-sandbox/index.ts";
import { createPluginCatalog } from "../libs/plugin-store/catalog.ts";
import { createPackageStore, MAX_FILE as MAX_PACKAGE_FILE } from "../libs/plugin-store/index.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPluginDeletions } from "../libs/postgres/plugin-deletions.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { createPluginSwitch } from "../libs/postgres/plugin-switch.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createRunSlots } from "../libs/valkey/plugin-run-slots.ts";
import { pluginSource } from "../modules/preferences/notification-settings/settings.ts";
import type { EventName } from "@unset-sh/plugin-contract";
import {
  createPlugins,
  createPluginsWhenOff,
  MAX_DATA_BYTES,
  NOTICES_PER_HOUR,
  PLUGIN_RUN_TIMEOUT_MS,
} from "../modules/plugins/broker.ts";
import { createConsentUpkeep } from "../modules/plugins/consents.ts";
import { createSpaceValues, VALUE_WRITES_PER_HOUR } from "../modules/plugins/space-values.ts";
import { createStoredValues } from "../modules/plugins/stored.ts";
import { createNotificationSettingsService } from "../modules/preferences/notification-settings/service.ts";
import { pluginNotices } from "./plugin-notices.ts";
import type { Bookmarks } from "../modules/bookmarks/service.ts";
import type { Communities } from "./communities.ts";
import type { GraphWiring } from "./graph.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePluginEvents } from "./plugin-events.ts";
import type { Stores } from "./stores.ts";

export function wirePlugins(
  stores: Stores,
  { graph, notificationSettings }: GraphWiring,
  bookmarks: Bookmarks,
  { communityMembership }: Communities,
  jobs: JobsWiring,
  // Only a check says otherwise: that sign-in already asks for the spaces, and where another image's packages are.
  { asksForSpaces = ASKS_FOR_PLUGIN_SPACES, approvedPlugins = APPROVED_PLUGINS } = {},
) {
  const {
    config,
    log,
    guard,
    pool,
    pdsCall,
    pluginDataLockPool,
    pluginInstallLockPool,
    queueValkey,
    authorizer,
    publicPages,
    publicProfiles,
    identity,
  } = stores;
  const pluginStore =
    config.PLUGIN_STORE_URL && config.PLUGIN_STORE_ACCESS_KEY && config.PLUGIN_STORE_SECRET_KEY
      ? createPackageStore({
          endpoint: new URL(config.PLUGIN_STORE_URL).origin,
          accessKeyId: config.PLUGIN_STORE_ACCESS_KEY,
          secretAccessKey: config.PLUGIN_STORE_SECRET_KEY,
          fetch: guardedFetch(guard, internalPolicy("plugin-store", [new URL(config.PLUGIN_STORE_URL).origin]), {
            timeoutMs: 5_000,
            maxBytes: MAX_PACKAGE_FILE,
          }),
        })
      : undefined;
  const pluginData =
    config.PLUGIN_STORE_URL && config.PLUGIN_DATA_ACCESS_KEY && config.PLUGIN_DATA_SECRET_KEY
      ? createPluginData({
          endpoint: new URL(config.PLUGIN_STORE_URL).origin,
          accessKeyId: config.PLUGIN_DATA_ACCESS_KEY,
          secretAccessKey: config.PLUGIN_DATA_SECRET_KEY,
          fetch: guardedFetch(guard, pluginDataPolicy(config.PLUGIN_STORE_URL), {
            timeoutMs: 5_000,
            maxBytes: 2 * MAX_DATA_BYTES,
          }),
        })
      : undefined;
  const pluginInstallations = createPluginInstallations(pool);
  // Built wherever sign-in asks for the spaces, whatever PLUGIN_VALUES says: values already there are still listed,
  // exported and deleted.
  const valueLimit =
    queueValkey === undefined ? undefined : createNoticeLimit(queueValkey, VALUE_WRITES_PER_HOUR, "plugin-values");
  const spaceValues = asksForSpaces
    ? createSpaceValues({
        spaces: createPluginSpaces(pdsCall),
        deletions: createPluginDeletions(pool),
        installations: pluginInstallations,
        // One count for all of a member's plugins: the limit is the account's.
        countWrite: async (member) => (await valueLimit?.(member, "all")) ?? false,
      })
    : undefined;
  const noticeLimit = queueValkey === undefined ? undefined : createNoticeLimit(queueValkey, NOTICES_PER_HOUR);
  // The bundle is in the image, so it is offered with no package store; plugins still need the store's RustFS for values.
  const offered =
    config.PLUGIN_SOURCE === "bundle"
      ? readPluginBundle(approvedPlugins, log)
      : pluginStore && {
          catalog: createPluginCatalog(pluginStore, config.PLUGIN_PACKAGES, log),
          packages: pluginStore,
        };
  // Read, merge and write of one member's values hold this lock, so API replicas never lose each other's writes.
  const serialize = <T>(key: string, work: () => Promise<T>): Promise<T> =>
    withAdvisoryLock({ pool: pluginDataLockPool, log }, LockNamespace.pluginData, key, work);
  const serializeInstall = <T>(key: string, work: () => Promise<T>): Promise<T> =>
    withAdvisoryLock({ pool: pluginInstallLockPool, log }, LockNamespace.pluginInstall, key, work, { keepAlive: true });
  const plugins =
    config.PLUGIN_RUNNER_URL === undefined || offered === undefined || pluginData === undefined
      ? undefined
      : createPlugins({
          ...offered,
          log,
          store: pluginInstallations,
          switches: createPluginSwitch(pool, { approvalRequired: config.PLUGIN_SOURCE === "bundle" }),
          runner: createPluginRunner({
            url: config.PLUGIN_RUNNER_URL,
            timeoutMs: PLUGIN_RUN_TIMEOUT_MS,
            onCall: (fields) => log.info("plugin.call", fields),
          }),
          authorizer,
          blockedBy: async (owner, viewer) => {
            const read = await graph.safety(owner, viewer).catch(() => null);
            return read?.ok !== true || read.value.blocked;
          },
          mayOpen: (owner) => publicPages.mayOpen(owner),
          data: pluginData,
          inSpaces: config.PLUGIN_VALUES === "space" ? spaceValues : undefined,
          serialize,
          serializeInstall,
          // With Valkey, a member's places are counted across every API process.
          ...(queueValkey === undefined ? {} : { slots: createRunSlots(queueValkey) }),
          handleOf: async (author) => {
            const did = parseDid(author);
            if (did === null) return null;
            const verdict = await identity.handleOf(did);
            return verdict.status === "verified" ? verdict.handle : null;
          },
          core: {
            // The public name, the same any member reads; the broker has already checked the member may read it.
            readProfile: async (_member, did) => {
              const read = await publicProfiles.read(did);
              if (!read.ok) return null;
              const { displayName, handle } = read.profile;
              return {
                did,
                ...(displayName === undefined || displayName === null ? {} : { displayName }),
                ...(handle === undefined || handle === "handle.invalid" ? {} : { handle }),
              };
            },
            notify: pluginNotices({
              memberUser: stores.memberUser,
              store: stores.notificationStore,
              ...(noticeLimit === undefined ? {} : { limit: noticeLimit }),
              choose: notificationSettings.choose,
            }),
            saveBookmark: async (member, plugin, target, allowed) => {
              const saved = await bookmarks.saveFor(member, plugin, target, allowed);
              if (saved.ok) return saved.value;
              const { failure } = saved;
              if (failure === "invalid" || failure === "rate_limited" || failure === "denied") return failure;
              if (saved.failure === "bookmarks_full") return "full";
              throw new Error(`bookmark not saved: ${saved.failure}`);
            },
            listBookmarks: async (member, plugin) => {
              const held = await bookmarks.listFor(member, plugin);
              if (!held.ok) throw new Error(`bookmarks not read: ${held.failure}`);
              return held.value.map(({ key, createdAt, subject, place }) => ({
                key,
                createdAt,
                ...(subject === undefined ? { href: place.href } : { subject: subject.uri }),
              }));
            },
            removeBookmark: async (member, plugin, key, allowed) => {
              const removed = await bookmarks.removeFor(member, plugin, key, allowed);
              if (removed.ok) return "removed";
              if (removed.failure === "not_found" || removed.failure === "denied") return removed.failure;
              throw new Error(`bookmark not removed: ${removed.failure}`);
            },
            clearBookmarkPlaces: async (member, plugin) => {
              const cleared = await bookmarks.clearPlaces(member, plugin);
              if (!cleared.ok) throw new Error(`bookmark places not removed: ${cleared.failure}`);
            },
          },
        });
  const events =
    plugins === undefined || jobs === undefined
      ? undefined
      : wirePluginEvents({ log, installations: pluginInstallations, plugins }, jobs);
  const raisePluginEvent = (did: Did, event: EventName, at: Date): void => events?.raise(did, event, at);
  return {
    plugins,
    /** Settles members' consents with the plugins Core offers; undefined where none are named. */
    settleConsents: offered && createConsentUpkeep(() => offered.catalog.approved(), pluginInstallations),
    /** What plugins stored, whether or not they can run. */
    storedValues: createStoredValues({
      store: pluginInstallations,
      catalog: offered?.catalog,
      data: pluginData,
      serialize,
    }),
    /** What plugins stored in members' own data servers; undefined while sign-in does not ask for those spaces. */
    spaceValues,
    raisePluginEvent,
    /** Resolves once the events raised so far are in the queue or given up. */
    pluginEventsRaised: async () => events?.raised(),
    routes: {
      spaceValues,
      valuesStay: config.PLUGIN_VALUES === "space",
      pluginsWhenOff: createPluginsWhenOff({ store: pluginInstallations, serializeInstall }),
      // Removing a plugin also drops its notification settings entry; a failure leaves an entry nothing reads.
      plugins:
        plugins === undefined
          ? undefined
          : {
              ...plugins,
              async remove(who: AccountUser, name: string) {
                const removed = await plugins.remove(who, name);
                if (removed === "removed") {
                  const forgot = await notificationSettings.forget(who.did, pluginSource(name)).catch(() => null);
                  if (forgot?.ok !== true) log.warn("notification.settings_forget_failed");
                }
                return removed;
              },
            },
      // The senders a member can choose for: their enabled plugins that notify, and the communities they are in.
      notificationSettings: createNotificationSettingsService(
        notificationSettings,
        async (did) =>
          plugins === undefined
            ? []
            : (await plugins.list(did)).offered
                .filter(
                  (plugin) =>
                    plugin.installation?.enabled === true &&
                    plugin.installation.operations.includes("sh.unset.plugin.notify"),
                )
                .map((plugin) => ({ name: plugin.manifest.name, title: plugin.manifest.title })),
        async (did) => {
          if (communityMembership === undefined) return [];
          const listed = await communityMembership.communitiesOf(did);
          return listed.ok ? listed.value.communities : null;
        },
      ),
    },
  };
}

export type PluginWiring = ReturnType<typeof wirePlugins>;
