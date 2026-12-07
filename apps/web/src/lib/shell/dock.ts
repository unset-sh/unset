// The shell's half of the chat box (the box's half is apps/chat src/core/dock.ts). The chat icon and a profile's
// Message link open the chat page from unset.cc in a frame here (`CHAT_ORIGIN/?dock`); without script they stay plain
// links to the chat page. The shell takes a message only from that frame's window and only from
// CHAT_ORIGIN, and posts only to CHAT_ORIGIN (HTML "Cross-document messaging": check origin and source). The ticket
// never passes through here: on `sign_in` the shell only points the frame at web's GET /chat/sign-in.
//
//   box -> shell  unset.dock.sign_in { state, stepUp? } | layout { menu, window } | count { unread } | close
//                 | logged_out { done } | setup (the box's "Continue setup": the shell opens the setup tab, since only
//                 it knows the path to come back to; posted inside the member's click, so the popup is allowed)
//                 | blocked (the member blocked someone in the box: the shell reloads its data)
//   shell -> box  unset.dock.open { did } | menu { open } | shown { shown } | theme { theme } | log_out

export const DOCK = "unset.dock.";
const STATE = /^[A-Za-z0-9_-]{43}$/;
const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]{1,2048}$/;

export type DockWindow = "none" | "open" | "minimised";
/** What the box shows: the recent-chat menu (over the window, if one is open), and its one conversation window. */
export type DockLayout = { readonly menu: boolean; readonly window: DockWindow };

export type BoxMessage =
  | { readonly kind: "sign_in"; readonly state: string; readonly stepUp: boolean }
  | { readonly kind: "layout"; readonly layout: DockLayout }
  | { readonly kind: "count"; readonly unread: number | null }
  | { readonly kind: "close" }
  | { readonly kind: "logged_out"; readonly done: boolean }
  | { readonly kind: "setup" }
  | { readonly kind: "blocked" };

/** What `event` says, or null when it is not from `frame` at `chatOrigin`, or not one of the box's shapes. */
export function boxMessage(
  event: Pick<MessageEvent, "source" | "origin" | "data">,
  frame: MessageEventSource | null | undefined,
  chatOrigin: string,
): BoxMessage | null {
  if (frame == null || event.source !== frame || event.origin !== chatOrigin) return null;
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return null;
  const { type, state, menu, window, unread, done, stepUp } = data as Record<string, unknown>;
  if (type === `${DOCK}sign_in` && typeof state === "string" && STATE.test(state)) {
    return { kind: "sign_in", state, stepUp: stepUp === true };
  }
  if (
    type === `${DOCK}layout` &&
    typeof menu === "boolean" &&
    (window === "none" || window === "open" || window === "minimised")
  ) {
    return { kind: "layout", layout: { menu, window } };
  }
  if (type === `${DOCK}count` && (unread === null || (Number.isSafeInteger(unread) && (unread as number) >= 0))) {
    return { kind: "count", unread: unread as number | null };
  }
  if (type === `${DOCK}close`) return { kind: "close" };
  if (type === `${DOCK}logged_out` && typeof done === "boolean") return { kind: "logged_out", done };
  if (type === `${DOCK}setup`) return { kind: "setup" };
  if (type === `${DOCK}blocked`) return { kind: "blocked" };
  return null;
}

/** What the shell asks the box for: a Message link's chat, or the menu opened or closed (the chat icon). */
export type Ask = { readonly did: string } | { readonly menu: boolean };

const askMessage = (ask: Ask) =>
  "did" in ask ? { type: `${DOCK}open`, did: ask.did } : { type: `${DOCK}menu`, open: ask.menu };

/**
 * The shell's last ask, kept until the box reports ready (a `count` with a number): until then, a sign-in hop reloads
 * the box's page, which drops what it was told, so each new chat page load is told again.
 */
export function pendingAsk() {
  let asked: Ask | null = null;
  let ready = false;
  return {
    /** A press: the message to post now (dropped by the caller if the page is not up yet). */
    press(ask: Ask) {
      if (!ready) asked = ask;
      return askMessage(ask);
    },
    /** A chat page loaded: the message to tell it, if an ask is still waiting. */
    loaded: () => (asked === null ? null : askMessage(asked)),
    /** The box's count: a number only while it is ready, null while it signs in or fails. */
    count(unread: number | null) {
      ready = unread !== null;
      if (ready) asked = null;
    },
  };
}

/**
 * Where the frame goes to sign the box in: web's hop, which comes back to `CHAT_ORIGIN/?dock#ticket=…`. `stepUp`: the
 * member chose their recovery key over their chat passkey, so the hop asks for the unset.sh passkey step-up.
 */
export const dockSignIn = (state: string, stepUp = false): string =>
  `/chat/sign-in?${new URLSearchParams({ state, dock: "", ...(stepUp ? { "step-up": "" } : {}) })}`;

/**
 * The frame's `allow`: WebAuthn for the chat origin, which asks for and adds its own unset.cc passkeys, and for web's
 * own /chat/confirm, which asks for the unset.sh passkey inside the frame. In `allow`, `'self'` is the shell's origin.
 */
export const dockAllow = (chatOrigin: string): string =>
  `publickey-credentials-get 'self' ${chatOrigin}; publickey-credentials-create ${chatOrigin}`;

/** Chat setup in a top-level unset.cc tab, whose "Back to Unset" returns to `path` here (figma-gap decision 2). */
export const setupHref = (chatOrigin: string, path: string): string =>
  `${chatOrigin}/setup?${new URLSearchParams({ return: path })}`;

/** The chat page with `did` on unset.cc, a phone's Message link (the door serves `/dm/:did`). */
export const dmHref = (chatOrigin: string, did: string): string => `${chatOrigin}/dm/${encodeURIComponent(did)}`;

/** The DID a Message link (`dmHref`) names, or null for any other link. */
export function dmTarget(href: string, chatOrigin: string): string | null {
  if (!URL.canParse(href)) return null;
  const url = new URL(href);
  if (url.origin !== chatOrigin || !url.pathname.startsWith("/dm/")) return null;
  let did: string;
  try {
    did = decodeURIComponent(url.pathname.slice("/dm/".length));
  } catch {
    return null;
  }
  return DID.test(did) ? did : null;
}

/**
 * A profile's Message link, or null: only for a signed-in member, with chat on, on a profile that is not their own,
 * whatever its privacy (anyone can be sent a request, Alex 2026-12-03). A request to a member who blocked them stays
 * pending, never shown to that member.
 */
export function messageHref(page: {
  readonly chat: string | null;
  readonly viewer: string | null;
  readonly did: string;
}): string | null {
  if (page.chat === null || page.viewer === null || page.viewer === page.did) return null;
  return dmHref(page.chat, page.did);
}
