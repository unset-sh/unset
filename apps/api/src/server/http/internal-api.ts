// The internal API: the operations only web's server calls, over the private network. Each feature's routes and
// schemas live in src/modules/<feature>/; this file adds the problem documents and the origin gate, and mounts them.
import { Elysia, ElysiaStatus, NotFound, ParseError, ValidationError } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { type AccountDeps, accountRoutes } from "../../modules/account/index.ts";
import { type BookmarkDeps, bookmarkRoutes } from "../../modules/bookmarks/index.ts";
import { type AgentDeps, agentRoutes } from "../../modules/agents/index.ts";
import { type ChatDeps, chatRoutes } from "../../modules/chat/index.ts";
import { type ConfirmationDeps, confirmationRoutes } from "../../modules/confirmation/index.ts";
import { type DiscoverabilityDeps, discoverabilityRoutes } from "../../modules/discoverability/index.ts";
import { type GraphDeps, graphRoutes } from "../../modules/graph/index.ts";
import { type ImageDeps, imageRoutes } from "../../modules/image/index.ts";
import { type HealthDeps, healthRoutes } from "../../modules/health/index.ts";
import { type NotificationDeps, notificationRoutes } from "../../modules/notifications/index.ts";
import {
  type NotificationSettingsDeps,
  notificationSettingsRoutes,
} from "../../modules/notification-settings/index.ts";
import { type PageDeps, pageRoutes } from "../../modules/page/index.ts";
import { type PasskeyDeps, passkeyRoutes } from "../../modules/passkey/index.ts";
import { type PluginDeps, pluginRoutes } from "../../modules/plugins/index.ts";
import { type PluginWorkerDeps, pluginWorkerRoutes } from "../../modules/plugin-worker/index.ts";
import { type PreferencesDeps, preferencesRoutes } from "../../modules/preferences/index.ts";
import { type ProfileDeps, profileRoutes } from "../../modules/profile/index.ts";
import { createVisibleCards } from "../../modules/profile/visible-cards.ts";
import { type ReportDeps, reportRoutes } from "../../modules/reports/index.ts";
import { type CommunityDeps, communityRoutes } from "../../modules/communities/index.ts";
import { type LinkPreviewDeps, linkPreviewRoutes } from "../../modules/link-previews/index.ts";
import { type OfficialDeps, officialRoutes } from "../../modules/official/index.ts";
import { type SearchDeps, searchRoutes } from "../../modules/search/index.ts";
import { type SessionDeps, sessionRoutes } from "../../modules/session/index.ts";
import { type SpaceSyncDeps, spaceSyncRoutes } from "../../modules/space-sync/index.ts";
import { type StyleDeps, styleRoutes } from "../../modules/style/index.ts";
import { type TrustDeps, trustRoutes } from "../../modules/trust/index.ts";
import type { Libs } from "../../libs/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./problem.ts";

/** What the internal API needs from the rest of the process: what each module needs, and web's origin. */
export type InternalApiDeps = HealthDeps &
  SessionDeps &
  AccountDeps &
  ProfileDeps &
  PageDeps &
  PreferencesDeps &
  StyleDeps &
  GraphDeps &
  BookmarkDeps &
  DiscoverabilityDeps &
  Omit<ImageDeps, "visibleCards"> &
  PasskeyDeps &
  ConfirmationDeps &
  NotificationDeps &
  NotificationSettingsDeps &
  SearchDeps &
  LinkPreviewDeps &
  ReportDeps &
  CommunityDeps &
  OfficialDeps &
  PluginDeps &
  PluginWorkerDeps &
  AgentDeps &
  SpaceSyncDeps &
  ChatDeps &
  TrustDeps & {
    /** The shared clients, one named plugin each (src/libs). */
    readonly libs: Libs;
    /** Web's origin: a request that carries a cookie must come from it. */
    readonly webOrigin: string;
  };

/**
 * A throwing `may` is no decision: the same `unavailable` a route already refuses with 503, before it calls the PDS,
 * the store, or anything else. The authorizer in packages/authz already answers `unavailable` instead of throwing;
 * this covers a check that throws anyway.
 */
function withDecision(authorizer: Authorizer): Authorizer {
  return {
    async may(principal, action, resource) {
      try {
        return await authorizer.may(principal, action, resource);
      } catch {
        return "unavailable";
      }
    },
    ready: () => authorizer.ready(),
  };
}

export function internalApi(deps: InternalApiDeps, log?: Logger) {
  const given = { ...deps, authorizer: withDecision(deps.authorizer) };
  // Filled after the routes mount. A response-schema log may name one of these templates, never the request path.
  const templates = new Set<string>();
  const app = new Elysia({ name: "internal-api" })
    // Every refusal is a problem document (./problem.ts), including the ones Elysia makes: a body that does not
    // parse or match its schema, a path with no route, and an error no handler caught. Elysia's own answers carry
    // the input and the error's message, so none is passed
    // on. That class sets `type` to the slot that failed and status 500 when the slot is `response` (the server
    // broke its own schema). Request validation stays 422. The log names the route template and the word
    // `response` only: `message` and `value` hold the invalid body, so they are not read. Global, so a path no
    // route matches answers the same way from the server around this group.
    .onError("global", ValidationError, ({ error, route, path, set, status }) => {
      set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      if (error.type === "response") {
        const template = route ?? path;
        log?.error("http.response_schema", {
          route: templates.has(template) ? template : "/*",
          reason: "response",
        });
        return status(500, problem(500, "failed"));
      }
      return status(422, problem(422, "invalid_request"));
    })
    .onError("global", ParseError, ({ set, status }) => {
      set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      return status(400, problem(400, "invalid_request"));
    })
    .onError("global", NotFound, ({ set, status }) => {
      set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      return status(404, problem(404, "not_found"));
    })
    .onError("global", ({ error, set, status }) => {
      log?.logError(error);
      set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      return status(500, problem(500, "failed"));
    })
    // Label route refusals after handling; keep response mapping in Elysia. Error hooks set this header themselves.
    // Elysia 2's `status()` returns ElysiaStatus with the numeric `status` field.
    .onAfterHandle("global", ({ set, responseValue }) => {
      const answered: unknown = responseValue instanceof ElysiaStatus ? responseValue.status : set.status;
      if (typeof answered === "number" && answered >= 400) set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
    })
    // A cookie is a credential a browser attaches by itself, so a request carrying one must come from web's origin;
    // a bearer token is not, and web's server sends it with no Origin (spike (c)). Better Auth makes the
    // same check on its own routes; this one covers every route mounted below it (internal-api.test.ts asks each).
    .onBeforeHandle(({ request, status }) => {
      if (request.headers.has("cookie") && request.headers.get("origin") !== given.webOrigin) {
        return status(403, problem(403, "untrusted_origin"));
      }
    })
    .use(healthRoutes(given))
    .use(officialRoutes(given))
    .use(sessionRoutes(given))
    .use(accountRoutes(given))
    .use(profileRoutes(given))
    .use(pageRoutes(given))
    .use(preferencesRoutes(given))
    .use(styleRoutes(given))
    .use(graphRoutes(given))
    .use(trustRoutes(given))
    .use(bookmarkRoutes(given))
    .use(discoverabilityRoutes(given))
    .use(imageRoutes({ ...given, visibleCards: createVisibleCards(given) }))
    .use(passkeyRoutes(given))
    .use(confirmationRoutes(given))
    .use(notificationRoutes(given))
    .use(notificationSettingsRoutes(given))
    .use(searchRoutes(given))
    .use(linkPreviewRoutes(given))
    .use(reportRoutes(given))
    .use(communityRoutes(given))
    .use(chatRoutes(given))
    .use(pluginRoutes(given))
    .use(pluginWorkerRoutes({ ...given, log }))
    .use(agentRoutes(given))
    .use(spaceSyncRoutes(given));
  for (const route of app.routes) templates.add(route.path);
  return app;
}
