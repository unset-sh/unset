// The current request's locals, for code that runs under a request without being handed its event: the logger, backend
// calls and step timing. SvelteKit's getRequestEvent (https://svelte.dev/docs/kit/$app-server) throws
// request_event_unavailable outside a request, such as at start or in a timer; there this is undefined. Kit 3.2.0
// names the error by its code on the message's first line (src/messages/internal/server.js).
import { getRequestEvent } from "$app/server";

/** The page this request is for, as a path to come back to: a read's whole address, a form's without its action. */
export function requestPage(): string {
  const { request, url } = getRequestEvent();
  return request.method === "GET" ? url.pathname + url.search : url.pathname;
}

const OUTSIDE_A_REQUEST = /^request_event_unavailable\n/;

export function requestLocals(): App.Locals | undefined {
  try {
    return getRequestEvent().locals;
  } catch (error) {
    if (error instanceof Error && OUTSIDE_A_REQUEST.test(error.message)) return undefined;
    throw error;
  }
}
