// What each route needs from the request gate (hooks.server.ts). Every route folder holds a policy.ts beside its
// +page/+server file: `export const policy = definePolicy({ ... })`. route-table.ts gathers them by route id, so a
// page and its rules live together and no shared table needs editing. This file imports nothing that imports it.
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
  /** A page unset.sh's own chat box frame may show (`frame-ancestors 'self'`); every other page refuses any frame. */
  framable?: true;
  /** A plugin's own UI page: served under PLUGIN_FRAME_CSP, a sandbox with no origin and no network, framed by this origin only. */
  pluginFrame?: true;
  /** Seconds a shared cache may keep an HTML 200 for a GET that sent no cookie at all; every other answer stays private. */
  visitorCacheSeconds?: number;
  /** /health only: no host check and no rate limit, so the container probe always reaches it. */
  probe?: true;
}>;

/** The policy this request counts against: its form action's, else the route's write policy, else `limit`. The action is the query's first key starting with `/`. */
export function limitFor(method: string, url: URL, policy: RoutePolicy): PolicyName {
  if (method !== "POST") return policy.limit;
  const action = [...url.searchParams.keys()].find((key) => key.startsWith("/"))?.slice(1);
  const limits = policy.actionLimits;
  const named =
    action !== undefined && limits !== undefined && Object.hasOwn(limits, action) ? limits[action] : undefined;
  return named ?? policy.writeLimit ?? policy.limit;
}

/** Typed helper for a route's policy.ts: `export const policy = definePolicy({ ... })`. */
export const definePolicy = (policy: RoutePolicy): RoutePolicy => policy;
