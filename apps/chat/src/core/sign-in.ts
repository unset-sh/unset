// The page's half of the sign-in hop (old ADRs 0099 and 0115). unset.sh sends the tab to `/#ticket=…`, and the box to
// `/?dock#ticket=…`; the page takes the ticket and removes it from the address bar and history before anything else
// runs (History API replaceState). A Message link is `/dm/<did>` or `/?with=<did>`: the door keeps that path through
// the hop and hands it back at redeem as `returnTo`.

type Tab = {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string };
  readonly history: { replaceState(data: unknown, unused: string, url: string): void };
};

/** The ticket in the fragment, or null; the fragment is gone from the address bar and history either way. */
export function takeTicket(tab: Tab): string | null {
  const tickets = new URLSearchParams(tab.location.hash.slice(1)).getAll("ticket");
  tab.history.replaceState(null, "", `${tab.location.pathname}${tab.location.search}`);
  return tickets.length === 1 && tickets[0] !== "" ? (tickets[0] ?? null) : null;
}

/** The door's sign-in hop for a tab, coming back to `path`; `stepUp` when the member chose their recovery key. */
export const hopPath = (path: string, stepUp = false): string =>
  `/sign-in?return=${encodeURIComponent(path)}${stepUp ? "&step-up" : ""}`;

/** Renew this long before the token ends, so a running sync never meets a dead token. */
const RENEW_AHEAD_MS = 60_000;
/** setTimeout's largest delay, a signed 32-bit count of milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export const renewDelayMs = (expiresAtMs: number, nowMs: number): number =>
  Math.min(MAX_TIMER_MS, Math.max(0, expiresAtMs - RENEW_AHEAD_MS - nowMs));

const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]{1,2048}$/;

/** The DID a Message link names, `/dm/<did>` or `?with=<did>`, or null. */
export function messageTarget(path: string): string | null {
  const url = new URL(path, "https://page.invalid");
  const dm = /^\/dm\/([^/]+)$/.exec(url.pathname)?.[1];
  const raw = dm === undefined ? url.searchParams.getAll("with") : [decodeURIComponent(dm)];
  return raw.length === 1 && raw[0] !== undefined && DID.test(raw[0]) ? raw[0] : null;
}
