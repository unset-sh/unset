<!--
  The chat box (protocol in #lib/shell/dock.ts): the chat page from unset.cc in a frame over the shell. The frame is made at the first open, so a page that never opens chat runs none; it stays,
  hidden or shown, while the member moves between pages, since the shell's layout stays. The message listener is on
  the window from the start, before the frame exists. Each message is taken only from the frame's window at
  CHAT_ORIGIN. A profile's Message link (`CHAT_ORIGIN/dm/<did>`) opens a conversation in it, and the top bar's chat icon
  (on a phone, More's Messages) opens and closes its recent-chat menu; without script both stay plain links. The box
  draws the menu, the window and the minimised tab; the shell only sizes the frame to what the box reports (Figma
  18:6267–18:10579): the menu takes the viewport below the top bar, transparent, so the box draws its scrim, the menu
  and any window behind it; a window alone is 360×560 at the bottom right (the whole screen on a phone), a minimised
  one 288×64 (wider than Figma's 228, so it fits "Name · Draft"). Log out with the box running tells the box first (it ends its chat device and wipes its stores),
  then signs out of unset.sh.

  The sandbox leaves out top navigation. It keeps same-origin and scripts, which the chat page needs for its storage,
  and popups, for the box's "Open messages in a tab" and the links on web's own pages it may show (/chat/confirm).
-->
<script lang="ts">
  import {
    type Ask,
    boxMessage,
    DOCK,
    type DockLayout,
    dmTarget,
    dockAllow,
    dockSignIn,
    pendingAsk,
    setupHref,
  } from "#lib/shell/dock.ts";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { themeOr } from "#lib/theme.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { invalidate, invalidateAll } from "$app/navigation";
  import { tick } from "svelte";

  let { origin, serverCount }: { origin: string; serverCount: number | null } = $props();

  /** How long Log out waits for the box to end its device; past it, unset.sh signs out anyway. */
  const LOG_OUT_WAIT_MS = 10_000;
  const OPEN_WAIT_MS = 15_000;
  const NONE: DockLayout = { menu: false, window: "none" };
  const place = (layout: DockLayout): string => {
    if (layout.menu) return "inset-x-0 top-(--shell-header-height) bottom-0";
    if (layout.window === "minimised") return "right-5.5 bottom-4 h-16 w-72 max-sm:bottom-20";
    return "right-5.5 bottom-4 h-[min(35rem,calc(100dvh-6rem))] w-90 max-sm:inset-0 max-sm:h-auto max-sm:w-auto";
  };

  let made = $state(false);
  let layout = $state<DockLayout>(NONE);
  const shown = $derived(layout.menu || layout.window !== "none");
  let frame = $state<HTMLIFrameElement>();
  /** The frame holds the chat page on CHAT_ORIGIN (not web's hop or confirm page): messages to it arrive. */
  let live = false;
  /** Asked for, but the box has not answered yet: the frame is blank, so the member is told it is coming. */
  let opening = $state(false);
  /** The box has not answered within OPEN_WAIT_MS: the member is offered another try instead of a blank frame. */
  let slow = $state(false);
  /** The frame holds one of web's own pages (the passkey step), which has no close button of its own. */
  let onWeb = $state(false);
  /** The box's own count while it sends one; null hands the icon back to the server's. */
  let liveCount = $state<number | null>(null);
  /** What the member last asked the box for, told again to each chat page load until the box is ready. */
  const asked = pendingAsk();
  let opener: HTMLElement | null = null;
  let loggedOut: (() => void) | undefined;

  /** The icon's count: the box's while it counts, else the server's; null draws no badge. */
  export const unread = (): number | null => liveCount ?? serverCount;
  export const menuOpen = (): boolean => layout.menu;

  function post(message: Record<string, unknown>): void {
    if (live) frame?.contentWindow?.postMessage(message, origin);
  }

  const themeNow = () => {
    const theme = document.documentElement.dataset["theme"];
    return themeOr(theme);
  };

  /** Asks the box for the menu or a chat, showing the frame as the box will draw it until the box reports. */
  function ask(what: Ask, next: DockLayout, from: HTMLElement | null): void {
    opener = from;
    made = true;
    opening = !live && (next.menu || next.window !== "none");
    layout = next;
    post(asked.press(what));
    // Keyboard focus goes into the box; its own page decides where (the frame exists after this tick).
    if (shown) void tick().then(() => frame?.focus());
    else opener?.focus();
  }

  /**
   * The chat icon, or More's Messages on a phone: opens the recent-chat menu, or closes it. `from` is where focus goes
   * back to when the box is hidden again (the pressed control, unless it is in a menu that closes).
   */
  export function toggle(event: MouseEvent, from = event.currentTarget as HTMLElement | null): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const menu = !layout.menu;
    ask({ menu }, { ...layout, menu }, from);
  }

  /** A profile's Message link opens that chat in the box. */
  function messageLink(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    const did = dmTarget(link.href, origin);
    if (did === null) return;
    event.preventDefault();
    ask({ did }, { menu: false, window: "open" }, link);
  }

  /** Log out (any form posting to /logout): the box logs out first, for up to LOG_OUT_WAIT_MS. */
  function logOut(event: SubmitEvent): void {
    const form = event.target;
    if (event.defaultPrevented) return;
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

  /** Loads the chat page again, as a first open does. */
  function retry(): void {
    if (frame === undefined) return;
    slow = false;
    opening = true;
    live = false;
    frame.src = `${origin}/?dock`;
  }

  function close(): void {
    opening = false;
    layout = NONE;
    opener?.focus();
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
      case "layout": {
        opening = false;
        const wasShown = shown;
        layout = message.layout;
        if (wasShown && !shown) opener?.focus();
        return;
      }
      case "count":
        liveCount = message.unread;
        asked.count(message.unread);
        return;
      case "close":
        opening = false;
        close();
        return;
      case "logged_out":
        loggedOut?.();
        return;
      case "setup":
        window.open(setupHref(origin, location.pathname + location.search), "_blank", "noopener");
        return;
      case "blocked":
        void invalidateAll();
        return;
    }
  }

  /** A page loaded in the frame. Only the chat page is cross-origin, so only then is its document out of reach. */
  function loaded(): void {
    live = frame?.contentDocument === null;
    onWeb = !live;
    if (!live) return land();
    post({ type: `${DOCK}theme`, theme: themeNow() });
    post({ type: `${DOCK}shown`, shown });
    const ask = asked.loaded();
    if (ask !== null) post(ask);
  }

  /**
   * One of web's own pages is in the frame, which is the member's own origin: Escape closes the box from inside it,
   * and focus, which a reloaded frame drops, goes to the page's first control or its heading.
   */
  function land(): void {
    const page = frame?.contentDocument;
    if (page == null) return;
    page.addEventListener("keydown", (event) => event.key === "Escape" && close());
    if (document.activeElement !== frame) return;
    const target =
      page.querySelector<HTMLElement>("main button, main a[href]") ?? page.querySelector<HTMLElement>("h1");
    if (target === null) return;
    if (!target.matches("button, a[href]")) target.tabIndex = -1;
    target.focus();
  }

  /** Back to a tab whose box is not counting (chat runs in another tab, or never opened): the server's count again. */
  function visible(): void {
    if (document.visibilityState === "visible" && liveCount === null) void invalidate("app:chat-count");
  }

  $effect(() => {
    if (!opening) return void (slow = false);
    const timer = window.setTimeout(() => (slow = true), OPEN_WAIT_MS);
    return () => window.clearTimeout(timer);
  });

  // Hidden, the box still runs, so it is told, and sends read receipts only while shown.
  $effect(() => {
    post({ type: `${DOCK}shown`, shown });
  });
</script>

<svelte:window onmessage={onMessage} onkeydown={(event) => onWeb && shown && event.key === "Escape" && close()} />
<svelte:document onclick={messageLink} onsubmit={logOut} onvisibilitychange={visible} />

{#if made}
  <div class="fixed z-20 {place(layout)}" hidden={!shown}>
    {#if slow}
      <div
        role="alert"
        class="absolute inset-x-4 top-4 z-10 flex flex-col gap-2 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
      >
        <p>{T.messagesSlow}</p>
        <div class="flex gap-2">
          <Button size="sm" onclick={retry}>{T.messagesRetry}</Button>
          <Button size="sm" variant="outline" onclick={close}>{T.closeMessages}</Button>
        </div>
      </div>
    {:else if opening}
      <p
        role="status"
        class="absolute inset-x-4 top-4 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
      >
        {T.messagesOpening}
      </p>
    {/if}
    {#if onWeb}
      <!-- The page in the frame (the passkey step) has no way out of the box; this is outside it, so it works there. -->
      <Button variant="ghost" size="icon-sm" class="absolute top-2 right-2 z-10 pointer-coarse:size-11" onclick={close}>
        <Icon name="close" size={20} label={T.closeMessages} />
      </Button>
    {/if}
    <iframe
      bind:this={frame}
      onload={loaded}
      src="{origin}/?dock"
      title={T.messagesBox}
      class="size-full bg-transparent"
      referrerpolicy="no-referrer"
      allow={dockAllow(origin)}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
    ></iframe>
  </div>
{/if}
