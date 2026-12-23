// What each route needs from the request gate (hooks.server.ts). routes.ts holds one per route id. This file imports
// nothing that imports it.
import type { PolicyName } from "./limits/policies.ts";

/** The CSP group of a response (csp.ts): `app` runs SvelteKit's client, `public` runs no script, `static` is never a page. */
export type PageGroup = "app" | "public" | "static";

export type RoutePolicy = Readonly<{
  group: PageGroup;
  /** A public page may opt in; its load must also confirm the content\'s search visibility. */
  search?: true;
  /** The rate-limit policy (a key of http/limits/policies.ts `policies`). */
  limit: PolicyName;
  /** The policy a POST counts against instead of `limit`, address and member buckets both (a page whose writes cost
   * more than its reads). */
  writeLimit?: PolicyName;
  /** The policy a POST to a named form action (`?/name`) counts against, in place of `writeLimit`. */
  actionLimits?: Readonly<Record<string, PolicyName>>;
  /** Largest POST body accepted, in bytes (Content-Length). Absent means the route takes no body. */
  maxBody?: number;
  /** This route's own deadline; otherwise REQUEST_DEADLINE_MS. */
  deadlineMs?: number;
  /**
   * Whether the route reads the member's session. `required`: visitors go to /login and unconfirmed members to
   * /setup/email. `onboarding`: as required, without the email gate. `optional`: anyone may see it. Absent: no read.
   */
  session?: "required" | "onboarding" | "optional";
  /** The route only asks whether the member is signed in: backend is asked every time, and it counts as no use. */
  sessionCheck?: true;
  /**
   * The route's posts that are taken for whoever is signed in, and why: each form action by name, `default` for a post
   * without one. Every other post must name the member its window was opened for (#lib/shell/opened-for.ts `asOpened`),
   * and is refused when the session is another's or it names none. src/posts.test.ts holds each
   * route to its list.
   */
  takesAnyMember?: Readonly<Record<string, string>>;
  /** A page unset.sh's own chat box frame may show (`frame-ancestors 'self'`); every other page refuses any frame. */
  framable?: true;
  /**
   * `page`: a plugin's own UI page, served under PLUGIN_FRAME_CSP, a sandbox with no origin. `wrapper`: our page around
   * it, under the policy its route names. Both are framed by this origin only.
   */
  pluginFrame?: "page" | "wrapper";
  /** /health only: no host check and no rate limit, so the container probe always reaches it. */
  probe?: true;
}>;

/** The member a POST's address says its window was opened for: its form action's value (`?/save=<did>`), else `member`. */
export function openedForOf(url: URL): string | null {
  const action = [...url.searchParams].find(([key]) => key.startsWith("/"));
  return action === undefined || action[1] === "" ? url.searchParams.get("member") : action[1];
}

/** The form action a POST's address asks for, as SvelteKit reads it: the query's first key starting with `/`. */
const actionOf = (url: URL): string | undefined =>
  [...url.searchParams.keys()].find((key) => key.startsWith("/"))?.slice(1);

/** Whether this request must come from a window of the member signed in: every POST its route does not list. */
export const needsItsMember = (method: string, url: URL, policy: RoutePolicy): boolean =>
  method === "POST" && !Object.hasOwn(policy.takesAnyMember ?? {}, actionOf(url) ?? "default");

/** The policy this request counts against: its form action's, else the route's write policy, else `limit`. */
export function limitFor(method: string, url: URL, policy: RoutePolicy): PolicyName {
  if (method !== "POST") return policy.limit;
  const action = actionOf(url);
  const limits = policy.actionLimits;
  const named =
    action !== undefined && limits !== undefined && Object.hasOwn(limits, action) ? limits[action] : undefined;
  return named ?? policy.writeLimit ?? policy.limit;
}
