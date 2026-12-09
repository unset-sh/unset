// The chat box's messages with unset.sh, which frames this page at `/?dock`. The box takes a message only from its parent
// window and only from WEB_ORIGIN, and posts only to WEB_ORIGIN; nothing secret is posted. The message list is in
// docs/dock.md.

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
