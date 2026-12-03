// The page's half of the sign-in hop (old ADRs 0099 and 0115). unset.sh sends the tab to `/#ticket=…`, and the box to
// `/?dock#ticket=…`; the page takes the ticket and removes it from the address bar and history before anything else
// runs (History API replaceState). A Message link is `/dm/<did>` or `/?with=<did>`: the door keeps that path through
// the hop and hands it back at redeem as `returnTo`.

type Tab = {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string };
  readonly history: { replaceState(data: unknown, unused: string, url: string): void };
};

/**
 * The ticket in the fragment, and the second one a reset hop brings (`reset`, or `force-reset` for "Lost your passkey
 * and recovery key?"), each or null; the fragment is gone from the address bar and history either way.
 */
export function takeTicket(tab: Tab): {
  readonly ticket: string | null;
  readonly reset: string | null;
  readonly forceReset: string | null;
} {
  const fragment = new URLSearchParams(tab.location.hash.slice(1));
  tab.history.replaceState(null, "", `${tab.location.pathname}${tab.location.search}`);
  const one = (name: string) => {
    const values = fragment.getAll(name);
    return values.length === 1 && values[0] !== "" ? (values[0] ?? null) : null;
  };
  return { ticket: one("ticket"), reset: one("reset"), forceReset: one("force-reset") };
}

/** What a hop asks unset.sh for beyond the session: the step-up, or a second ticket that resets the identity. */
export type HopKind = "step-up" | "reset" | "force-reset";

/**
 * The door's sign-in hop for a tab, coming back to `path`; `step-up` when the member chose their recovery key; `reset`
 * for "Start setup again" and `force-reset` for "Lost your passkey and recovery key?", whose second ticket replaces
 * the signing identity (the door adds the step-up).
 */
export const hopPath = (path: string, kind?: HopKind): string =>
  `/sign-in?return=${encodeURIComponent(path)}${kind === undefined ? "" : `&${kind}`}`;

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

/** A path on unset.sh, in the door's RETURN_PATH shape: one leading slash, printable ASCII, no backslash. */
const WEB_PATH = /^\/(?![/\\])[\x21-\x5b\x5d-\x7e]{0,511}$/;

/**
 * Where "Back to Unset" goes from a `/setup?return=<path>` tab (onboarding's deep link): `webOrigin` and that path,
 * only for a path on unset.sh itself; null on any other page, or for a `return` that is anything else.
 */
export function setupReturn(
  location: { readonly pathname: string; readonly search: string },
  webOrigin: string | null,
): string | null {
  const back = new URLSearchParams(location.search).getAll("return");
  if (location.pathname !== "/setup" || webOrigin === null || back.length !== 1) return null;
  return WEB_PATH.test(back[0] ?? "") ? `${webOrigin}${back[0]}` : null;
}

/**
 * Security settings' "Get a new recovery key" link: `/setup?step=new-key`; "Unlock older messages": `old-key`; the
 * box's "Lost your passkey and recovery key?", which opens a tab: `lost`.
 */
export const wantsStep = (
  location: { readonly pathname: string; readonly search: string },
  step: "new-key" | "old-key" | "lost",
): boolean => location.pathname === "/setup" && new URLSearchParams(location.search).getAll("step").join() === step;
