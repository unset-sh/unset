// What a window's scripts read stays its own member's. Another tab can sign in as someone else while a page stays open,
// and SvelteKit's next read of the page's data would then be theirs, beside forms that still name the first member. So
// every read here says whom the window was opened for, and the request gate refuses it when somebody else is signed in
// (hooks.server.ts `sessionProblem`), before anything of theirs is read. SvelteKit reads page data through
// `window.fetch` so that an app can wrap it (runtime/client/client.js `load_data`, kit 3.5.3).
import { page } from "$app/state";
import { OPENED_FOR_HEADER, openedForValue } from "./opened-for.ts";

const DATA_SUFFIX = "/__data.json";
const KIT_PARAM = "x-sveltekit-";
const NODES_PARAM = "x-sveltekit-invalidated";

/** Set by a refused read, and taken back by page data asked for after it: every page that runs the client reads the session. */
let refused = $state(false);
/** How many reads were asked, and how many had been at the last refusal: an answer to one of those is from before it. */
let asked = 0;
let askedAtRefusal = 0;

/** Whether this window's last read was refused because another account is signed in, for the root layout's notice. */
export const readRefused = (): boolean => refused;

/** The page a data read is of, as path and query without SvelteKit's own parameters. */
function pageOf(url: Pick<URL, "pathname" | "search">): string {
  const query = new URLSearchParams([...new URLSearchParams(url.search)].filter(([key]) => !key.startsWith(KIT_PARAM)));
  return `${url.pathname.replace(DATA_SUFFIX, "") || "/"}?${query}`;
}

/** SvelteKit's answer for "nothing changed": each part of the page keeps the data it has. */
function unchanged(url: URL): Response {
  const nodes = [...(url.searchParams.get(NODES_PARAM) ?? "")].map(() => ({ type: "skip" }));
  return new Response(`${JSON.stringify({ type: "data", nodes })}\n`, {
    headers: { "content-type": "application/json" },
  });
}

/**
 * Whether a data read is the app shell's own (routes/(app)/+layout.svelte): its layout is read again and the root's is
 * not. A page being opened leaves the shell as it is, and a refresh after a form reads the root's again too.
 */
const isShells = (url: URL): boolean => (url.searchParams.get(NODES_PARAM) ?? "").startsWith("01");

/** Whether SvelteKit can show this answer on the page it is of: no refusal, no failed load and no other address. */
async function hasPageData(answer: Response): Promise<boolean> {
  if (!answer.ok) return false;
  try {
    // The first line has every part; the rest is what they still wait for.
    const [first = ""] = (await answer.clone().text()).split("\n");
    const { type, nodes } = JSON.parse(first) as { type?: string; nodes?: ({ type: string } | null)[] };
    return type === "data" && nodes !== undefined && nodes.every((node) => node?.type !== "error");
  } catch {
    return false;
  }
}

/**
 * Wraps `window.fetch` once, when SvelteKit's client starts. A refused read of the page on screen leaves it as it is,
 * typed words included. So does a shell's own read that fails, which the member did not ask for: SvelteKit would load
 * the whole page again (`load_root_error_page`), or follow a redirect. What they do next meets the failure itself.
 * Any other refused read is given back as refused: SvelteKit then opens a link as a new document, which is the new
 * member's.
 */
export function guardReads(): void {
  const send = window.fetch.bind(window);
  const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read once in this call, never shown
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    const openedFor = openedForValue();
    const reads = (init?.method ?? request?.method ?? "GET").toUpperCase() === "GET";
    const ours = url.protocol === location.protocol && url.host === location.host;
    if (!reads || !ours || openedFor === undefined) return send(input, init);

    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set(OPENED_FOR_HEADER, openedFor);
    const pageData = url.pathname.endsWith(DATA_SUFFIX);
    const onScreen = pageData && pageOf(url) === pageOf(page.url);
    const unasked = onScreen && isShells(url);
    asked += 1;
    const mine = asked;
    let answer: Response;
    let isAnothers: boolean;
    try {
      answer = await send(input, { ...init, headers });
      isAnothers = answer.status === 409 && (await answer.clone().text()).trim() === "account.changed";
    } catch (cause) {
      if (unasked) return unchanged(url);
      throw cause;
    }
    if (!isAnothers) {
      if (unasked && !(await hasPageData(answer))) return unchanged(url);
      if (answer.ok && pageData && mine > askedAtRefusal) refused = false;
      return answer;
    }
    refused = true;
    askedAtRefusal = asked;
    return onScreen ? unchanged(url) : answer;
  };
  window.fetch = Object.assign(guarded, send);
}
