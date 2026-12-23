// What starts with SvelteKit's client: the guard on what this window reads (#lib/shell/window-reads.svelte.ts), the
// watch for a sign-out in another tab (#lib/shell/every-tab.ts), and the error hooks. An error no page handled is reported to /client-errors by route, class and status, at most five a page load.
import type { ClientInit, HandleClientError } from "@sveltejs/kit/hooks";
import { page } from "$app/state";
import { kindOf, REPORT_PATH, reportBody, UNMATCHED_ROUTE } from "#lib/client-errors/report.ts";
import { messageForString, messageOf } from "#lib/errors/index.ts";
import { watchSignOut } from "#lib/shell/every-tab.ts";
import { guardReads } from "#lib/shell/window-reads.svelte.ts";

const MAX_REPORTS = 5;
let reports = 0;

function report(route: string | null, error: unknown, status: number): void {
  if (reports >= MAX_REPORTS) return;
  reports += 1;
  try {
    navigator.sendBeacon(REPORT_PATH, reportBody({ route: route ?? UNMATCHED_ROUTE, kind: kindOf(error), status }));
  } catch {
    return;
  }
}

export const init: ClientInit = () => {
  guardReads();
  watchSignOut();
  window.addEventListener("error", (event) => report(page.route.id, event.error, 0));
  window.addEventListener("unhandledrejection", (event) => report(page.route.id, event.reason, 0));
};

/** The catalog text a page shows, as the server hook gives it. Only an unknown error is reported. */
export const handleError: HandleClientError = (caught) => {
  if (caught.kind === "framework")
    return { message: messageOf(caught.error.status === 404 ? "http.not_found" : "http.bad_request") };
  if (caught.kind === "app") return { ...caught.error, message: messageForString(caught.error.message) };
  report(caught.event.route.id, caught.error, 500);
  return { message: messageOf("internal.error") };
};
