// The current request's locals, for code that runs under a request without being handed its event: the logger, backend
// calls, shared reads and step timing. SvelteKit's getRequestEvent (https://svelte.dev/docs/kit/$app-server) throws
// outside a request, such as at start or in a timer; there this is undefined.
import { getRequestEvent } from "$app/server";

export function requestLocals(): App.Locals | undefined {
  try {
    return getRequestEvent().locals;
  } catch {
    return undefined;
  }
}
