// The chat box's talk with unset.sh (old ADR 0115). The shell frames this page at `/?dock`; the door lets only
// WEB_ORIGIN frame it, and writes that origin into the page's `unset-web-origin` meta. The box takes a message only
// from its parent window and only from WEB_ORIGIN, and posts only to WEB_ORIGIN (HTML "Cross-document messaging":
// check origin and source). Nothing secret is ever posted: the ticket reaches the box by web's redirect, never through
// the shell's script.
//
//   box -> shell  unset.dock.sign_in { state, stepUp } the box's one-time value; the shell sets the frame's src to
//                                                     WEB_ORIGIN/chat/sign-in?state=<state>&dock, which comes back
//                                                     to /?dock#ticket=…; stepUp (the recovery key chosen over the
//                                                     chat passkey) adds &step-up
//   box -> shell  unset.dock.layout { menu, window }  menu: boolean, window: "none" | "open" | "minimised"; the shell
//                                                     sizes the frame: the menu takes the viewport below the toolbar
//                                                     (transparent: the box draws its scrim, menu and window), else
//                                                     the window's own size at bottom-right, or hidden for "none"
//   box -> shell  unset.dock.count { unread }         a number for the chat icon, or null when the box stops counting
//   box -> shell  unset.dock.close                    the box's Close: the shell hides the frame
//   box -> shell  unset.dock.logged_out { done }      after log_out; done false when the door could not end the device
//   box -> shell  unset.dock.setup                    "Continue setup": the shell opens CHAT_ORIGIN/setup?return=<its
//                                                     path> in a tab, inside the member's click; nothing else crosses
//   box -> shell  unset.dock.blocked                  the member blocked someone here: the shell reloads its page,
//                                                     so a Message link to them goes
//   shell -> box  unset.dock.open { did }             a profile's Message link
//   shell -> box  unset.dock.menu { open }            the chat icon: open or close the recent-chat menu
//   shell -> box  unset.dock.shown { shown }          whether the frame is visible, for read receipts (starts false)
//   shell -> box  unset.dock.theme { theme }          "light" | "dark" | "system"
//   shell -> box  unset.dock.log_out                  unset.sh's Log out, before it ends the web session

export const DOCK = "unset.dock.";
export const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]{1,2048}$/;

export type Theme = "light" | "dark" | "system";
export type DockWindow = "none" | "open" | "minimised";
export type DockLayout = { readonly menu: boolean; readonly window: DockWindow };

export type ShellMessage =
  | { readonly kind: "open"; readonly did: string }
  | { readonly kind: "menu"; readonly open: boolean }
  | { readonly kind: "shown"; readonly shown: boolean }
  | { readonly kind: "theme"; readonly theme: Theme }
  | { readonly kind: "log_out" };

export type BoxMessage =
  | { readonly type: "unset.dock.sign_in"; readonly state: string; readonly stepUp: boolean }
  | ({ readonly type: "unset.dock.layout" } & DockLayout)
  | { readonly type: "unset.dock.count"; readonly unread: number | null }
  | { readonly type: "unset.dock.close" }
  | { readonly type: "unset.dock.logged_out"; readonly done: boolean }
  | { readonly type: "unset.dock.setup" }
  | { readonly type: "unset.dock.blocked" };

/** What `event` says, or null when it is not from `parent` at `webOrigin`, or not one of the shell's shapes. */
export function shellMessage(event: MessageEvent, parent: MessageEventSource, webOrigin: string): ShellMessage | null {
  if (event.source !== parent || event.origin !== webOrigin) return null;
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return null;
  const { type, did, shown, theme, open } = data as Record<string, unknown>;
  if (type === `${DOCK}open` && typeof did === "string" && DID.test(did)) return { kind: "open", did };
  if (type === `${DOCK}menu` && typeof open === "boolean") return { kind: "menu", open };
  if (type === `${DOCK}shown` && typeof shown === "boolean") return { kind: "shown", shown };
  if (type === `${DOCK}theme` && (theme === "light" || theme === "dark" || theme === "system")) {
    return { kind: "theme", theme };
  }
  if (type === `${DOCK}log_out`) return { kind: "log_out" };
  return null;
}

/** The meta the door fills with WEB_ORIGIN; null when it is missing or not an origin (the box then stays shut). */
export function webOriginOf(meta: string | null | undefined): string | null {
  try {
    return meta != null && new URL(meta).origin === meta ? meta : null;
  } catch {
    return null;
  }
}
