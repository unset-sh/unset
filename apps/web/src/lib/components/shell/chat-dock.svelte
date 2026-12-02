<!--
  The chat box (old ADR 0115; protocol in #lib/shell/dock.ts): on a wider screen, the chat page from unset.cc in a frame
  at the corner of the shell. The frame is made at the first open, so a page that never opens chat runs none; it stays,
  hidden or shown, while the member moves between pages, since the shell's layout stays. The message listener is on
  the window from the start, before the frame exists. Each message is taken only from the frame's window at
  CHAT_ORIGIN. A profile's Message link (`CHAT_ORIGIN/dm/<did>`) and the top bar's chat icon open it; on a phone both
  stay plain links. Log out with the box running tells the box first (it ends its chat device and wipes its stores),
  then signs out of unset.sh.

  The sandbox leaves out top navigation. It keeps same-origin and scripts, which the chat page needs for its storage,
  and popups, for the box's "Open full chat" and the links on web's own pages it may show (/chat/confirm).
-->
<script lang="ts">
  import { boxMessage, DOCK, type DockLayout, dmTarget, dockAllow, dockSignIn, WIDE } from "#lib/shell/dock.ts";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { tick } from "svelte";

  let { origin, serverCount }: { origin: string; serverCount: number | null } = $props();

  /** How long Log out waits for the box to end its device; past it, unset.sh signs out anyway. */
  const LOG_OUT_WAIT_MS = 10_000;
  const PLACE: Record<DockLayout, string> = {
    list: "top-18 h-[min(32rem,calc(100dvh-6rem))] w-96 rounded-lg border",
    chat: "bottom-4 h-[min(36rem,calc(100dvh-6rem))] w-96 rounded-lg border",
    minimised: "bottom-4 size-14 rounded-full",
  };

  let made = $state(false);
  let shown = $state(false);
  let layout = $state<DockLayout>("list");
  let frame = $state<HTMLIFrameElement>();
  /** The frame holds the chat page on CHAT_ORIGIN (not web's hop or confirm page): messages to it arrive. */
  let live = false;
  /** The box's own count while it sends one; null hands the icon back to the server's. */
  let liveCount = $state<number | null>(null);
  /** What to tell the box once its page has loaded. */
  let asked: { did: string } | "list" | null = null;
  let opener: HTMLElement | null = null;
  let loggedOut: (() => void) | undefined;

  /** The icon's count: the box's while it counts, else the server's; null draws no badge. */
  export const unread = (): number | null => liveCount ?? serverCount;
  export const isShown = (): boolean => shown;

  function post(message: Record<string, unknown>): void {
    if (live) frame?.contentWindow?.postMessage(message, origin);
  }

  const themeNow = () => {
    const theme = document.documentElement.dataset["theme"];
    return theme === "light" || theme === "dark" || theme === "system" ? theme : "dark";
  };

  /** Shows the box with the list, or the chat with `did`. False on a phone, where the caller's link is followed. */
  function open(what: { did: string } | "list", from: HTMLElement | null): boolean {
    if (!window.matchMedia(WIDE).matches) return false;
    opener = from;
    made = true;
    shown = true;
    if (live) post(what === "list" ? { type: `${DOCK}list` } : { type: `${DOCK}open`, did: what.did });
    else asked = what;
    // Keyboard focus goes into the box; its own page decides where (the frame exists after this tick).
    void tick().then(() => frame?.focus());
    return true;
  }

  /** The chat icon: open on the list; pressed on the list, hide; pressed over a chat, back to the list. */
  export function toggle(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (shown && layout === "list") {
      event.preventDefault();
      shown = false;
      return;
    }
    if (open("list", event.currentTarget as HTMLElement)) event.preventDefault();
  }

  /** A profile's Message link opens that chat in the box. */
  function messageLink(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    const did = dmTarget(link.href, origin);
    if (did !== null && open({ did }, link)) event.preventDefault();
  }

  /** Log out (any form posting to /logout): the box logs out first, for up to LOG_OUT_WAIT_MS. */
  function logOut(event: SubmitEvent): void {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || new URL(form.action).pathname !== "/logout") return;
    if (!live || frame?.contentWindow == null) return;
    event.preventDefault();
    if (loggedOut !== undefined) return;
    const timer = window.setTimeout(() => loggedOut?.(), LOG_OUT_WAIT_MS);
    loggedOut = () => {
      window.clearTimeout(timer);
      form.submit();
    };
    post({ type: `${DOCK}log_out` });
  }

  function onMessage(event: MessageEvent): void {
    const message = boxMessage(event, frame?.contentWindow, origin);
    if (message === null || frame === undefined) return;
    switch (message.kind) {
      case "sign_in":
        // The frame leaves the chat page for web's hop, which brings it back (with a new load event).
        live = false;
        frame.src = dockSignIn(message.state, message.stepUp);
        return;
      case "layout":
        layout = message.layout;
        return;
      case "count":
        liveCount = message.unread;
        return;
      case "close":
        shown = false;
        opener?.focus();
        return;
      case "logged_out":
        loggedOut?.();
        return;
    }
  }

  /** A page loaded in the frame. Only the chat page is cross-origin, so only then is its document out of reach. */
  function loaded(): void {
    live = frame?.contentDocument === null;
    if (!live) return;
    post({ type: `${DOCK}theme`, theme: themeNow() });
    post({ type: `${DOCK}shown`, shown });
    if (asked !== null) post(asked === "list" ? { type: `${DOCK}list` } : { type: `${DOCK}open`, did: asked.did });
    asked = null;
  }

  // Hidden, the box still runs, so it is told, and sends read receipts only while shown.
  $effect(() => {
    post({ type: `${DOCK}shown`, shown });
  });
</script>

<svelte:window onmessage={onMessage} />
<svelte:document onclick={messageLink} onsubmit={logOut} />

{#if made}
  <div class="fixed right-4 z-20 overflow-hidden bg-background shadow-lg {PLACE[layout]}" hidden={!shown}>
    <iframe
      bind:this={frame}
      onload={loaded}
      src="{origin}/?dock"
      title={T.messagesBox}
      class="size-full"
      referrerpolicy="no-referrer"
      allow={dockAllow(origin)}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
    ></iframe>
  </div>
{/if}
