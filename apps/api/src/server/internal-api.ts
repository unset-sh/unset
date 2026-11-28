// The internal API: the operations only web's server calls, over the private network (agent-kit org-0015, proposed).
// Each feature's routes and schemas live in src/modules/<feature>/ (Elysia's feature layout,
// https://elysiajs.com/essential/best-practice.html); this file adds what every route shares, the problem documents
// and the origin gate, and mounts them. Its route schemas are the contract; serve.ts adds the official OpenAPI
// documentation routes. A public API, when there is one, is a separate group with its own contract, never
// added here.
import { Elysia, ElysiaStatus, NotFound, ParseError, ValidationError } from "elysia";
import type { Authorizer } from "../domains/access/index.ts";
import { HEALTH_ACCESS, type HealthDeps, healthRoutes } from "../modules/health/index.ts";
import { PAGE_ACCESS, type PageDeps, pageRoutes } from "../modules/page/index.ts";
import { PASSKEY_ACCESS, type PasskeyDeps, passkeyRoutes } from "../modules/passkey/index.ts";
import { PROFILE_ACCESS, type ProfileDeps, profileRoutes } from "../modules/profile/index.ts";
import { SESSION_ACCESS, type SessionDeps, sessionRoutes } from "../modules/session/index.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./problem.ts";

/** What the internal API needs from the rest of the process: what each module needs, and web's origin. */
export type InternalApiDeps = HealthDeps &
  SessionDeps &
  ProfileDeps &
  PageDeps &
  PasskeyDeps & {
    /** Web's origin: a request that carries a cookie must come from it (org-0015). */
    readonly webOrigin: string;
  };

/**
 * What each route needs before it runs (agent-kit org-0018): `public`, no session; `caller`, a session and nothing
 * more, for a route that only says who the caller is; or the resource and action the authorizer is asked about.
 * Each module lists its own; internal-api.test.ts fails a route missing here, so no route can skip the question.
 */
export const ROUTE_ACCESS = {
  ...HEALTH_ACCESS,
  ...SESSION_ACCESS,
  ...PROFILE_ACCESS,
  ...PAGE_ACCESS,
  ...PASSKEY_ACCESS,
} as const;

/**
 * A throwing `may` is no decision: the same `unavailable` a route already refuses with 503, before it calls the PDS,
 * the store, or anything else. The authorizer in packages/access already answers `unavailable` instead of throwing;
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

export function internalApi(deps: InternalApiDeps) {
  const given = { ...deps, authorizer: withDecision(deps.authorizer) };
  return (
    new Elysia({ name: "internal-api" })
      // Every refusal is a problem document (./problem.ts), including the ones Elysia makes: a body that does not
      // parse or match its schema, a path with no route, and an error no handler caught. Elysia's own answers carry
      // the input and the error's message (Elysia 2.0.0-rc.6 dist/error.mjs `ValidationError`), so none is passed
      // on. Global, so a path no route matches answers the same way from the server around this group.
      .onError("global", ValidationError, ({ set, status }) => {
        set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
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
      .onError("global", ({ set, status }) => {
        set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
        return status(500, problem(500, "failed"));
      })
      // Label route refusals after handling; keep response mapping in Elysia. Error hooks set this header themselves.
      // Elysia 2's `status()` returns ElysiaStatus with the numeric `status` field.
      .onAfterHandle("global", ({ set, responseValue }) => {
        const answered = responseValue instanceof ElysiaStatus ? responseValue.status : set.status;
        if (typeof answered === "number" && answered >= 400) set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
      })
      // A cookie is a credential a browser attaches by itself, so a request carrying one must come from web's origin;
      // a bearer token is not, and web's server sends it with no Origin (org-0015; spike (c)). Better Auth makes the
      // same check on its own routes; this one covers every route mounted below it (internal-api.test.ts asks each).
      .onBeforeHandle(({ request, status }) => {
        if (request.headers.has("cookie") && request.headers.get("origin") !== given.webOrigin) {
          return status(403, problem(403, "untrusted_origin"));
        }
      })
      .use(healthRoutes(given))
      .use(sessionRoutes(given))
      .use(profileRoutes(given))
      .use(pageRoutes(given))
      .use(passkeyRoutes(given))
  );
}
