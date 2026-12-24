// For tests of the built server: a page as its reader meets it, found by role and name instead of by markup.
import { within } from "@testing-library/svelte";
// @ts-expect-error jsdom ships no types
import * as jsdom from "jsdom";

const { JSDOM } = jsdom as { JSDOM: new (html: string, options: { url: string }) => { window: Window } };

/** The page's HTML, parsed as if it came from `url`, so each link's `href` is the address it leads to. */
export function readPage(html: string, url: string) {
  const { document } = new JSDOM(html, { url }).window;
  const page = within(document.body);
  return {
    ...page,
    document,
    /** Where the link with this name leads, or undefined when the page has no such link. */
    leadsTo: (name: string) => page.queryByRole<HTMLAnchorElement>("link", { name })?.href,
  };
}
