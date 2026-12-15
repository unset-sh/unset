// The backend process's composition root: load the configuration (refusing to start on a missing or invalid key),
// build each area once in dependency order (src/wiring/), and hand what they built to the server.
import { bootOrExit, ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { libsOf } from "./libs/index.ts";
import { authzSeed } from "./libs/openfga/plugin.ts";
import { isReady } from "./modules/health/service.ts";
import { telemetryVariablesSet } from "./libs/auth/index.ts";
import { backendConfig } from "./config.ts";
import type { InternalApiDeps } from "./server/http/internal-api.ts";
import { createServer, serve } from "./server/http/serve.ts";
import { createLogger } from "./shared/log/index.ts";
import { wireAuth } from "./wiring/auth.ts";
import { wireBookmarks } from "./wiring/bookmarks.ts";
import { wireChat } from "./wiring/chat.ts";
import { wireChatAccounts } from "./wiring/chat-accounts.ts";
import { wireCommunities } from "./wiring/communities.ts";
import { wireGraph } from "./wiring/graph.ts";
import { wireHousekeeping } from "./wiring/housekeeping.ts";
import { wireImages } from "./wiring/images.ts";
import { wireModeration } from "./wiring/moderation.ts";
import { wirePageCards } from "./wiring/page-cards.ts";
import { wirePages } from "./wiring/pages.ts";
import { wirePlugins } from "./wiring/plugins.ts";
import { wireSearch } from "./wiring/search.ts";
import { wireStores } from "./wiring/stores.ts";
import { wireUploads } from "./wiring/uploads.ts";

// Better Auth sends telemetry once both of these are set, whatever its config says (better-auth.ts). Checked first, so
// no other key can hide it.
const telemetry = telemetryVariablesSet(process.env);
if (telemetry.length > 0) exitOnConfigError(new ConfigError(telemetry.map((key) => ({ key, reason: "invalid" }))));

const config = bootOrExit(backendConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });

const stores = await wireStores({ config, log });
const images = wireImages(stores);
const chatAccounts = await wireChatAccounts(stores);
const graph = wireGraph({ ...stores, chatBlocks: chatAccounts.chatBlocks });
const uploads = await wireUploads(stores, images);
const communities = wireCommunities(stores, images, graph);
const bookmarks = wireBookmarks(stores);
const plugins = await wirePlugins(stores, graph, bookmarks, communities);
const pages = wirePages(stores, images, uploads, wirePageCards(stores, images), plugins);
const moderation = await wireModeration(stores, graph, uploads);
const auth = wireAuth(stores, chatAccounts, graph, pages, plugins);
const chat = await wireChat(stores, chatAccounts, graph, auth);
const search = wireSearch(stores);
const housekeeping = wireHousekeeping(stores, uploads, chatAccounts, auth);

const clients = {
  db: stores.database,
  authDatabase: stores.authDatabase,
  openfga: stores.authz,
  openfgaSeed: authzSeed(config),
  valkey: stores.valkeys,
};

const deps = {
  libs: libsOf(clients),
  ...auth.routes,
  ...graph.routes,
  ...pages.routes,
  ...communities.routes,
  ...plugins.routes,
  ...moderation.routes,
  ...chat.routes,
  ...search.routes,
  bookmarks,
  official: (did: string) => config.OFFICIAL_ACCOUNTS.includes(did),
  officialAccounts: config.OFFICIAL_ACCOUNTS,
  authorizer: stores.authorizer,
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
    await Promise.all([housekeeping.stop(), plugins.pluginCalls?.stop()]);
  },
);
