// What both pages inside a plugin's page (routes/(app)/plugins/[name]) hold a request to.
import { error } from "@sveltejs/kit";

const PLACE = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;

/** A place in a plugin's page, as its notices name one; null when it is not one. */
export const asPlace = (at: string | null): string | null => (at !== null && PLACE.test(at) ? at : null);

/**
 * Refuses a request that does not load a frame: a plugin's page opened by its own address would be a page at ours that
 * may go anywhere. Every browser unset supports names the destination (https://www.w3.org/TR/fetch-metadata/#sec-fetch-dest-header;
 * Safari since 16.4), so one that names none is refused too.
 */
export function onlyFramed(request: Request): void {
  if (request.headers.get("sec-fetch-dest") !== "iframe") error(400, "http.bad_request");
}
