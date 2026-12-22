// Plugins run in the plugin runner, from packages in RustFS read with the API's read-only key; all of it or none. Their
// stored values sit in the same RustFS behind the API's own key to bucket plugin-data, their events on the queue
// Valkey, and the runner's calls to Core arrive on their own listener.
import { type Did, parseDid } from "../domains/identity/index.ts";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createPluginData, pluginDataPolicy } from "../libs/plugin-data/index.ts";
import { createPluginRunner } from "../libs/plugin-sandbox/index.ts";
import { createWorkerEnvelopeReader, workerKeys } from "../libs/plugin-worker/envelope.ts";
import { createPluginCatalog } from "../libs/plugin-store/catalog.ts";
import { createPackageStore, MAX_FILE as MAX_PACKAGE_FILE } from "../libs/plugin-store/index.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { createPluginEvents } from "../libs/valkey/plugin-events.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createPluginRuns } from "../libs/valkey/plugin-runs.ts";
import { createWorkerTokenStore } from "../libs/valkey/worker-tokens.ts";
import { pluginSource } from "../domains/notifications/settings.ts";
import { type MemberEvent, type PluginEvent, raiseFor, schedule } from "../domains/plugins/events.ts";
import { createPlugins, MAX_DATA_BYTES, NOTICES_PER_HOUR, PLUGIN_RUN_TIMEOUT_MS } from "../domains/plugins/index.ts";
import { createWorkerSessions } from "../domains/plugins/worker-session.ts";
import { createNotificationSettingsService } from "../modules/notification-settings/service.ts";
import { pluginNotices } from "../server/jobs/plugin-notices.ts";
import { servePluginCalls } from "../server/http/serve.ts";
import type { Bookmarks } from "../modules/bookmarks/service.ts";
import type { Communities } from "./communities.ts";
import type { GraphWiring } from "./graph.ts";
import type { Stores } from "./stores.ts";

export async function wirePlugins(
  stores: Stores,
  { graph, notificationSettings }: GraphWiring,
  bookmarks: Bookmarks,
  { communityMembership }: Communities,
) {
  const {
    config,
    log,
    guard,
    pool,
    lockPool,
    pluginInstallLockPool,
    queueValkey,
    authorizer,
    pluginProjection,
    publicProfiles,
    handles,
    tls,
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
  const noticeLimit = queueValkey === undefined ? undefined : createNoticeLimit(queueValkey, NOTICES_PER_HOUR);
  const pluginInstallations = createPluginInstallations(pool);
  const plugins =
    config.PLUGIN_RUNNER_URL === undefined || pluginStore === undefined
      ? undefined
      : createPlugins({
          catalog: createPluginCatalog(pluginStore, config.PLUGIN_PACKAGES, log),
          log,
          packages: pluginStore,
          store: pluginInstallations,
          projection: pluginProjection,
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
          ...(pluginData === undefined ? {} : { data: pluginData }),
          // Read, merge and write of one member's values hold this lock, so API replicas never lose each other's writes.
          serialize: (key, work) => withAdvisoryLock({ pool: lockPool, log }, LockNamespace.pluginData, key, work),
          serializeInstall: (key, work) =>
            withAdvisoryLock({ pool: pluginInstallLockPool, log }, LockNamespace.pluginInstall, key, work, {
              keepAlive: true,
            }),
          // With Valkey, run tokens are shared by every API process whose broker a run's calls may reach.
          ...(queueValkey === undefined ? {} : { runs: createPluginRuns(queueValkey) }),
          onRollbackFailed: () => log.error("plugin.install_rollback_failed"),
          handleOf: async (author) => {
            const did = parseDid(author);
            if (did === null) return null;
            const verdict = await handles.verifyHandle(did);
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
                ...(handle === "handle.invalid" ? {} : { handle }),
              };
            },
            notify: pluginNotices({
              memberUser: stores.memberUser,
              store: stores.notificationStore,
              ...(noticeLimit === undefined ? {} : { limit: noticeLimit }),
              choose: notificationSettings.choose,
            }),
            saveBookmark: async (member, plugin, target) => {
              const saved = await bookmarks.saveFor(member, plugin, target);
              if (saved.ok) return saved.value;
              if (saved.failure === "invalid" || saved.failure === "rate_limited") return saved.failure;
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
            removeBookmark: async (member, plugin, key) => {
              const removed = await bookmarks.removeFor(member, plugin, key);
              if (removed.ok) return "removed";
              if (removed.failure === "not_found") return "not_found";
              throw new Error(`bookmark not removed: ${removed.failure}`);
            },
            clearBookmarkPlaces: async (member, plugin) => {
              const cleared = await bookmarks.clearPlaces(member, plugin);
              if (!cleared.ok) throw new Error(`bookmark places not removed: ${cleared.failure}`);
            },
          },
        });
  // The events about a member that Core raises for their plugins, on the plugin worker's queue. A raise that fails is
  // logged and dropped: the member's own action has already succeeded.
  const pluginEvents =
    plugins === undefined || queueValkey === undefined ? undefined : createPluginEvents(queueValkey, { log });
  const raisePluginEvent = (did: Did, event: MemberEvent, input: object, key: string): void => {
    if (pluginEvents === undefined) return;
    raiseFor({ installations: pluginInstallations, queue: pluginEvents }, did, event, input, key).catch(() =>
      log.warn("plugin.event_raise_failed"),
    );
  };
  // The plugin worker's routes (modules/plugin-worker): its sessions and the events and runs it asks for.
  const workerKeyMap =
    config.PLUGIN_WORKER_PUBLIC_KEY === undefined ? undefined : await workerKeys(config.PLUGIN_WORKER_PUBLIC_KEY);
  const pluginWorker =
    plugins === undefined || queueValkey === undefined || pluginEvents === undefined || workerKeyMap === undefined
      ? undefined
      : {
          ...createWorkerSessions({
            read: createWorkerEnvelopeReader({ keys: workerKeyMap }),
            store: createWorkerTokenStore(queueValkey),
          }),
          schedule: () => schedule({ installations: pluginInstallations, queue: pluginEvents }),
          held: (id: string) => pluginEvents.held(id),
          runEvent: ({ did, plugin, event, input }: PluginEvent) => plugins.runEvent(did, plugin, event, input),
        };
  // The runner's calls to Core, admitted by run token on their own listener.
  const pluginCalls = plugins === undefined ? undefined : servePluginCalls(plugins, config.PLUGIN_CALLS_PORT, log, tls);
  return {
    plugins,
    raisePluginEvent,
    pluginCalls,
    routes: {
      // Removing a plugin also drops its notification settings entry; a failure leaves an entry nothing reads.
      plugins:
        plugins === undefined
          ? undefined
          : {
              ...plugins,
              async remove(did: Did, name: string) {
                const removed = await plugins.remove(did, name);
                if (removed === "removed") {
                  const forgot = await notificationSettings.forget(did, pluginSource(name)).catch(() => null);
                  if (forgot?.ok !== true) log.warn("notification.settings_forget_failed");
                }
                return removed;
              },
            },
      pluginWorker,
      // The senders a member can choose for: their enabled plugins that notify, and the communities they are in.
      notificationSettings: createNotificationSettingsService(
        notificationSettings,
        async (did) =>
          plugins === undefined
            ? []
            : (await plugins.list(did))
                .filter(
                  (plugin) =>
                    plugin.installation?.enabled === true &&
                    plugin.installation.operations.includes("sh.unset.plugin.notify"),
                )
                .map((plugin) => ({ name: plugin.manifest.name, title: plugin.manifest.title })),
        async (did) => {
          if (communityMembership === undefined) return [];
          const listed = await communityMembership.communitiesOf(did);
          return listed.ok ? listed.value : null;
        },
      ),
    },
  };
}

export type PluginWiring = Awaited<ReturnType<typeof wirePlugins>>;
