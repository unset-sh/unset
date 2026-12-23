// The backend process's composition root: load the configuration (refusing to start on a missing or invalid key),
// build each area once in dependency order (src/wiring/), and hand what they built to the server.
import { LIMITS } from "@unset-sh/plugin-contract";
import { bootOrExit, ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { STOP_WITHIN_MS } from "./libs/atproto/oauth/renewals.ts";
import { createPrivateRecords, newRecordKey } from "./libs/atproto/pds/space-repo.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { LockNamespace, REQUEST_QUEUE_MS, withAdvisoryLock } from "./libs/postgres/lock.ts";
import { requireSchema } from "./libs/postgres/require-schema.ts";
import { createNoticeLimit } from "./libs/valkey/plugin-notices.ts";
import { createBookmarks } from "./modules/bookmarks/service.ts";
import { uploadsAllowed } from "./modules/image/upload.ts";
import { isReady } from "./shared/http/health/service.ts";
import { telemetryVariablesSet } from "./libs/auth/index.ts";
import { backendConfig } from "./config.ts";
import type { InternalApiDeps } from "./app.ts";
import { createServer, serve } from "./serve.ts";
import { createLogger } from "./shared/log/index.ts";
import { wireAuth } from "./wiring/auth.ts";
import { wireChat } from "./wiring/chat.ts";
import { wireChatAccounts } from "./wiring/chat-accounts.ts";
import { wireCommunities } from "./wiring/communities.ts";
import { wireGraph } from "./wiring/graph.ts";
import { wireHousekeeping } from "./wiring/housekeeping.ts";
import { wireHeldPictures } from "./wiring/held-pictures.ts";
import { wireImages } from "./wiring/images.ts";
import { wireJobs } from "./wiring/jobs.ts";
import { wireModeration } from "./wiring/moderation.ts";
import { wirePageCards } from "./wiring/page-cards.ts";
import { wirePageJob } from "./wiring/page-job.ts";
import { wirePagePictures } from "./wiring/page-pictures.ts";
import { wirePages } from "./wiring/pages.ts";
import { pluginBookmarkLimit } from "./wiring/plugin-bookmarks.ts";
import { wirePlugins } from "./wiring/plugins.ts";
import { wirePublicIndex } from "./wiring/public-index.ts";
import { wireSearch } from "./wiring/search.ts";
import { wireStores } from "./wiring/stores.ts";
import { wireUploads } from "./wiring/uploads.ts";

// Better Auth sends telemetry once both of these are set, whatever its config says (better-auth.ts). Checked first, so
// no other key can hide it.
const telemetry = telemetryVariablesSet(process.env);
if (telemetry.length > 0) exitOnConfigError(new ConfigError(telemetry.map((key) => ({ key, reason: "invalid" }))));

const config = bootOrExit(backendConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });

// As for the known-abuse list, which only a place where every account is a test account may start without (config.ts).
const membersAreReal = !uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip");
await requireSchema(connectionOf(config), log, { membersAreReal });
const stores = await wireStores({ config, log });
const heldPictures = await wireHeldPictures(stores);
const images = wireImages(stores, heldPictures);
const chatAccounts = await wireChatAccounts(stores);
const jobs = wireJobs(stores);
const graph = wireGraph(stores, chatAccounts.chatBlocks, jobs);
const uploads = wireUploads(stores, images, heldPictures);
const communities = wireCommunities(stores, images, graph);
const pagePictures = wirePagePictures(stores, images, communities.routes, jobs);
// Bookmarks in the member's private space, each member's changes taking turns across replicas.
const bookmarks = createBookmarks({
  own: createPrivateRecords(stores.pdsCall),
  now: () => new Date().toISOString(),
  newKey: newRecordKey,
  pluginLimit: pluginBookmarkLimit(
    log,
    stores.queueValkey === undefined
      ? undefined
      : createNoticeLimit(stores.queueValkey, LIMITS.bookmarksPerHour, "plugin-bookmarks"),
  ),
  serialize: (did, work) =>
    withAdvisoryLock({ pool: stores.memberServerLockPool, log }, LockNamespace.bookmarks, did, work, {
      keepAlive: true,
      queueMs: REQUEST_QUEUE_MS,
    }),
});
const plugins = wirePlugins(stores, graph, bookmarks, communities, jobs);
const pageJob = wirePageJob(stores, images, jobs, stores.config.TAP_URL !== undefined);
const pages = wirePages(stores, images, uploads, wirePageCards(stores, images), plugins, pageJob);
const moderation = await wireModeration(stores, graph, heldPictures);
const auth = wireAuth(stores, chatAccounts, graph, pages, plugins, jobs);
const chat = await wireChat(stores, chatAccounts, graph, auth);
const search = wireSearch(stores);
const publicIndex = wirePublicIndex(stores, jobs);
const housekeeping = wireHousekeeping(
  stores,
  uploads,
  chatAccounts,
  auth,
  plugins,
  communities,
  heldPictures.sweepHashes,
  jobs,
);

const clients = {
  db: stores.database,
  authDatabase: stores.authDatabase,
  valkey: stores.valkeys,
};

const deps = {
  probes: clients,
  ...auth.routes,
  ...graph.routes,
  ...pages.routes,
  ...communities.routes,
  ...pagePictures,
  ...plugins.routes,
  ...moderation.routes,
  ...chat.routes,
  ...search.routes,
  bookmarks,
  official: (did: string) => config.OFFICIAL_ACCOUNTS.includes(did),
  officialAccounts: config.OFFICIAL_ACCOUNTS,
  authorizer: stores.authorizer,
  publicPages: stores.publicPages,
  webOrigin: config.WEB_ORIGIN,
} satisfies InternalApiDeps;

const ready = () => isReady(clients);
serve(
  createServer(deps, log),
  ready,
  log,
  { api: config.LISTEN_PORT, probe: config.PROBE_PORT },
  stores.tls,
  async () => {
    await Promise.all([
      // The comparison is a job and uses the index's connections, so its work ends first.
      Promise.resolve(jobs?.stopWork()).then(() => publicIndex?.stop()),
      housekeeping.stop(),
      stores.finishRenewals(),
    ]);
  },
  // A request that finishes meanwhile can still ask for a job, so the queue is left last.
  async () => {
    await plugins.pluginEventsRaised();
    await jobs?.stop();
  },
  STOP_WITHIN_MS,
  async () => {
    const away = await stores.valkeys.queueAway();
    const [jobsExhausted, pages, graphOldestS, grantsOverdue, leftoversOverdue, index] = await Promise.all([
      // Not asked during an outage: a silent queue would make every number late.
      away === false ? jobs?.exhausted() : undefined,
      // Postgres knows these, and they are what shows that an outage leaves work undone.
      pageJob.waiting(),
      graph.graphOldestS(),
      housekeeping.grantsOverdue(),
      housekeeping.leftoversOverdue(),
      publicIndex?.counts(),
    ]);
    return {
      ...(away === undefined ? {} : { queueAway: Number(away) }),
      ...(jobsExhausted === undefined ? {} : { jobsExhausted }),
      ...(pages === undefined ? {} : { pagesStuck: pages.stuck, pagesOldestS: pages.oldestS }),
      ...(graphOldestS === undefined ? {} : { graphOldestS }),
      ...(grantsOverdue === undefined ? {} : { grantsOverdue }),
      ...(leftoversOverdue === undefined ? {} : { leftoversOverdue }),
      ...index,
    };
  },
);
