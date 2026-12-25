// The internal API: the operations only web's server calls, over the private network. Each feature's routes and
// schemas live in src/modules/<feature>/; this file adds the problem documents and the origin gate, and mounts them.
import { Elysia, ElysiaStatus, NotFound, ParseError, ValidationError } from "elysia";
import type { Authorizer } from "./shared/authz/index.ts";
import * as account from "./modules/account/index.ts";
import * as bookmarks from "./modules/bookmarks/index.ts";
import * as agents from "./modules/agents/index.ts";
import * as chat from "./modules/chat/index.ts";
import * as discoverability from "./modules/profile/discoverability/index.ts";
import * as graph from "./modules/graph/index.ts";
import * as image from "./modules/image/index.ts";
import * as health from "./shared/http/health/index.ts";
import * as notifications from "./modules/notifications/index.ts";
import * as notificationSettings from "./modules/preferences/notification-settings/index.ts";
import * as page from "./modules/page/index.ts";
import * as plugins from "./modules/plugins/index.ts";
import * as preferences from "./modules/preferences/index.ts";
import * as profile from "./modules/profile/index.ts";
import { createVisibleCards } from "./modules/profile/visible-cards.ts";
import * as reports from "./modules/reports/index.ts";
import * as communities from "./modules/communities/index.ts";
import * as linkPreviews from "./modules/page/link-previews/index.ts";
import * as official from "./modules/profile/official/index.ts";
import * as search from "./modules/search/index.ts";
import * as security from "./modules/security/index.ts";
import * as session from "./modules/session/index.ts";
import * as spaceSync from "./shared/ingestion/space-sync/index.ts";
import * as style from "./modules/page/style/index.ts";
import * as trust from "./modules/account/trust/index.ts";
import type { Logger } from "./shared/log/index.ts";
import { BUSY_RETRY_S, isBusy, TurnOverError } from "./shared/busy.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./shared/http/problem.ts";
import { StoreError } from "./shared/store-error.ts";
import { createUploadPlaces, type UploadPlaces } from "./shared/http/upload-places.ts";

/** What the internal API needs from the rest of the process: what each module needs, and web's origin. */
export type InternalApiDeps = health.HealthDeps &
  session.SessionDeps &
  Omit<account.AccountDeps, "exportPlaces"> &
  profile.ProfileDeps &
  page.PageDeps &
  preferences.PreferencesDeps &
  style.StyleDeps &
  graph.GraphDeps &
  bookmarks.BookmarkDeps &
  discoverability.DiscoverabilityDeps &
  Omit<image.ImageDeps, "visibleCards" | "uploadPlaces"> &
  security.SecurityDeps &
  notifications.NotificationDeps &
  notificationSettings.NotificationSettingsDeps &
  search.SearchDeps &
  Omit<linkPreviews.LinkPreviewDeps, "previewPlaces"> &
  reports.ReportDeps &
  communities.CommunityDeps &
  official.OfficialDeps &
  plugins.PluginDeps &
  agents.AgentDeps &
  spaceSync.SpaceSyncDeps &
  chat.ChatDeps &
  trust.TrustDeps & {
    /** What /health asks: the shared clients' readiness (src/libs). */
    readonly probes: health.HealthDeps["probes"];
    /** Web's origin: a request that carries a cookie must come from it. */
    readonly webOrigin: string;
  };

/** Chat's answers stay as they are until its own work: its door hears of a refused report as of one that was not sent. */
function reportForChat(report: InternalApiDeps["report"]): InternalApiDeps["report"] {
  return (
    report &&
    (async (...asked) => {
      const sent = await report(...asked);
      return !sent.ok && sent.failure === "failed" ? { ok: false, failure: "pds_unreachable" } : sent;
    })
  );
}

/**
 * A throwing `may` is no decision: the same `unavailable` a route already refuses with 503, before it calls the PDS,
 * the store, or anything else. The authorizer (libs/postgres/authorizer.ts) already answers `unavailable` instead of throwing;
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
  };
}

export function internalApi(
  deps: InternalApiDeps,
  log?: Logger,
  uploadPlaces: UploadPlaces = createUploadPlaces(),
  previewPlaces: linkPreviews.PreviewPlaces = linkPreviews.createPreviewPlaces(),
  exportPlaces: account.ExportPlaces = account.createExportPlaces(),
) {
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
      set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      if (isBusy(error) || error instanceof TurnOverError) {
        set.headers["retry-after"] = String(BUSY_RETRY_S);
        // Only the routes that change a page name this answer in their types; web shows it as unavailable for any other.
        return status(503, problem(503, "busy")) as never;
      }
      log?.logError(error);
      // Whose session or grant it is could not be read: no answer about the caller, and worth another try. The code is
      // the one every route lists (ALWAYS in problem.ts), since web's types hold what this returns for each route.
      if (error instanceof StoreError && error.code !== "store.superseded") {
        return status(503, problem(503, "failed"));
      }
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
    // same check on its own routes; this one covers every route mounted below it (app.test.ts asks each).
    .onBeforeHandle(({ request, status }) => {
      if (request.headers.has("cookie") && request.headers.get("origin") !== given.webOrigin) {
        return status(403, problem(403, "untrusted_origin"));
      }
    })
    .use(health.plugin(given))
    .use(official.plugin(given))
    .use(session.plugin(given))
    .use(account.plugin({ ...given, exportPlaces }))
    .use(profile.plugin(given))
    .use(page.plugin(given))
    .use(preferences.plugin(given))
    .use(style.plugin(given))
    .use(graph.plugin(given))
    .use(trust.plugin(given))
    .use(bookmarks.plugin(given))
    .use(discoverability.plugin(given))
    .use(image.plugin({ ...given, uploadPlaces, visibleCards: createVisibleCards(given) }))
    .use(security.plugin(given))
    .use(notifications.plugin(given))
    .use(notificationSettings.plugin(given))
    .use(search.plugin(given))
    .use(linkPreviews.plugin({ ...given, previewPlaces }))
    .use(reports.plugin(given))
    .use(communities.plugin(given))
    .use(chat.plugin({ ...given, report: reportForChat(given.report) }))
    .use(plugins.plugin(given))
    .use(agents.plugin(given))
    .use(spaceSync.plugin(given));
  for (const route of app.routes) templates.add(route.path);
  return app;
}
