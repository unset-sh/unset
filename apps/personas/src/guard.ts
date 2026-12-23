// Staging only: every host a persona's browser may reach carries a `staging` label, and every other request is aborted.
import type { BrowserContext, Frame } from "@playwright/test";

/** An entry is an exact host, or a suffix when it starts with a dot (".staging.unset.ac" covers handle hosts). */
export function isAllowed(host: string, allowed: readonly string[]): boolean {
  const name = host.toLowerCase();
  return allowed.some((entry) => (entry.startsWith(".") ? name.endsWith(entry) : name === entry));
}

/** Whether `frame` shows a page of exactly `site`: its scheme, host and port, and not an address that begins like it. */
export function isOn(frame: Frame, site: URL): boolean {
  const url = URL.parse(frame.url());
  return url !== null && url.origin === site.origin;
}

/** Why this setup could reach something other than staging, or null when it cannot. */
export function stagingProblem(origins: readonly URL[], allowed: readonly string[]): string | null {
  if (allowed.length === 0) return "no allowed hosts";
  const notStaging = allowed.find((entry) => !entry.toLowerCase().split(".").includes("staging"));
  if (notStaging !== undefined) return `allowed host ${notStaging} is not a staging host`;
  const outside = origins.find((origin) => origin.protocol !== "https:" || !isAllowed(origin.hostname, allowed));
  return outside === undefined ? null : `${outside.origin} is not an allowed https origin`;
}

/** Aborts every http(s) request whose host is not allowed, before it leaves the browser. */
export async function fence(context: BrowserContext, allowed: readonly string[], onBlocked: () => void) {
  await context.route(/^https?:\/\//, (route) => {
    const host = new URL(route.request().url()).hostname;
    if (isAllowed(host, allowed)) return route.fallback();
    onBlocked();
    return route.abort("blockedbyclient");
  });
}

/**
 * The Chromium argument that finds no address for any host but the allowed ones. It holds for the whole browser: also for
 * WebSockets and for what a worker asks for, which `fence` does not see. `fence` still says when a page asks for one.
 * https://www.chromium.org/developers/design-documents/network-stack/socks-proxy/ describes the rule.
 */
export function onlyHosts(allowed: readonly string[]): string {
  const except = allowed.map((entry) => `EXCLUDE ${entry.startsWith(".") ? `*${entry}` : entry}`);
  return `--host-resolver-rules=${["MAP * ~NOTFOUND", ...except].join(" , ")}`;
}
