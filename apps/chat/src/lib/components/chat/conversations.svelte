<!--
  The conversations: the recent-chat rows and one open conversation. A Message link (`/dm/<did>`, `?with=<did>`, or
  the shell's open) opens the conversation already had with that person, or offers to send them a request, which makes
  the room only on that press. A member the door does not answer for reads the same as one who cannot be messaged, so
  the page never says whether someone has chat.
  In the box (`dock`, Figma 18:6267–18:10579) the rows are the menu (dock-menu.svelte), which the shell's chat icon
  opens and closes through `menu`, and the conversation is one window (dock-window.svelte) that the menu opens over,
  that minimises to a 288×64 tab (wider than Figma's 228, Alex: it names the draft or the new messages), and that keeps each conversation's unsent text while the member switches. This
  component reports what it shows to the shell (`box.layout`); nothing of a conversation crosses. In a tab, the rows
  and the conversation sit side by side, one at a time on a narrow screen.
-->
<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import { tick } from "svelte";
  import {
    ago,
    type Conversation as Item,
    type ConversationId,
    type Conversations,
  } from "../../../core/conversations.ts";
  import type { DockLayout, DockWindow as WindowState } from "../../../core/dock.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import Avatar from "./avatar.svelte";
  import Conversation from "./conversation.svelte";
  import DockMenu from "./dock-menu.svelte";
  import DockWindow from "./dock-window.svelte";
  import PersonName from "./person-name.svelte";

  let {
    conversations,
    names,
    openWith,
    openAt,
    dock,
    box = null,
    menu = $bindable(false),
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<string | null>;
    /** A Message link's chat id, "not_found", "rate_limited", or null; `openAt` tells one press of the link from the next. */
    openWith: string | null;
    openAt: number;
    dock: boolean;
    /** The box's line to the shell (boot.ts Box); null in a tab. */
    box?: { readonly layout: (layout: DockLayout) => void } | null;
    /** The recent-chat menu is open (box only): the shell's chat icon sets it, and choosing or dismissing clears it. */
    menu?: boolean;
  } = $props();

  // shortcut: the screen's width stands for the shell's phone layout, since the frame's own width is the window's;
  // a desktop window narrower than 40rem gets the desktop header. Upgrade if the shell starts telling the box.
  const phone = $derived(dock && window.screen.width < 640);

  let list: readonly Item[] = $state([]);
  let open: ConversationId | null = $state(null);
  /** The person a request would go to, while nothing is made yet. */
  let asking: string | null = $state(null);
  let minimised = $state(false);
  let starting = $state(false);
  let problem: string | null = $state(null);
  let now = $state(Date.now());
  let windowRef: HTMLElement | undefined = $state();
  let tabRef: HTMLElement | undefined = $state();
  const drafts = new SvelteMap<ConversationId, string>();

  const rows = $derived([...list.filter((c) => c.request), ...list.filter((c) => !c.request)]);
  const openItem = $derived(list.find((c) => c.id === open));
  const windowState: WindowState = $derived(
    open === null && asking === null ? "none" : minimised ? "minimised" : "open",
  );

  $effect(() => conversations.watchList((next) => (list = next)));

  $effect(() => {
    const timer = window.setInterval(() => (now = Date.now()), 60_000);
    return () => window.clearInterval(timer);
  });

  $effect(() => {
    if (dock) box?.layout({ menu, window: windowState });
  });

  $effect(() => {
    void openAt;
    const chatId = openWith;
    if (chatId === null) return;
    if (chatId === "not_found" || chatId === "rate_limited") {
      problem = chatId === "not_found" ? "This member cannot be messaged." : "Too many tries, wait a minute.";
      open = null;
      asking = null;
      menu = dock;
      return;
    }
    void conversations.find(chatId).then((found) => {
      if (found !== null) return select(found);
      open = null;
      asking = chatId;
      minimised = false;
      menu = false;
    });
  });

  function select(id: ConversationId) {
    open = id;
    asking = null;
    problem = null;
    minimised = false;
    menu = false;
    // Into the window: its composer when it has one.
    void tick().then(() => (document.getElementById("composer") ?? windowRef)?.focus());
  }

  /** Back to the rows: in the box, the menu (the window closes on a phone and stays on a wider screen). */
  function back() {
    if (!dock || phone) {
      open = null;
      asking = null;
    }
    if (dock) menu = true;
  }

  function closeWindow() {
    open = null;
    asking = null;
    minimised = false;
  }

  function closeMenu() {
    menu = false;
    // The menu was over a window: focus goes back to it.
    void tick().then(() => (minimised ? tabRef : windowRef)?.focus());
  }

  function minimise() {
    minimised = true;
    void tick().then(() => tabRef?.focus());
  }

  function restore() {
    minimised = false;
    void tick().then(() => windowRef?.focus());
  }

  async function sendRequest() {
    if (asking === null || starting) return;
    starting = true;
    const started = await conversations.start(asking);
    starting = false;
    if (started === null) problem = "The request could not be sent. Try again in a moment.";
    else select(started);
  }

  const other = $derived(openItem?.with ?? asking);
  /** The minimised tab's note (Alex): "N new" first, then "Draft", else none ("Open conversation" below the name). */
  const tabNote = $derived(
    (openItem?.unread ?? 0) > 0
      ? `${openItem?.unread} new`
      : open !== null && (drafts.get(open) ?? "") !== ""
        ? "Draft"
        : null,
  );
</script>

{#snippet rowList()}
  {#if problem !== null && windowState === "none"}
    <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
  {/if}
  {#if rows.length === 0}
    <p class="px-3 pt-1 pb-3 text-sm text-muted-foreground">
      No conversations yet. Use Message on someone's unset.sh profile to start one.
    </p>
  {:else}
    <ul class="flex flex-col gap-1">
      {#each rows as item (item.id)}
        <li>
          <button
            type="button"
            class="flex w-full items-center gap-3 rounded-md p-3 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current=true]:bg-muted"
            aria-current={item.id === open ? "true" : undefined}
            data-menu-item
            onclick={() => select(item.id)}
          >
            <Avatar {names} chatId={item.with} />
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex items-center gap-2">
                <span class="min-w-0 flex-1 truncate text-sm font-medium"
                  ><PersonName {names} chatId={item.with} /></span
                >
                {#if item.lastActiveAt > 0}
                  <time
                    class="shrink-0 text-xs text-muted-foreground"
                    datetime={new Date(item.lastActiveAt).toISOString()}>{ago(item.lastActiveAt, now)}</time
                  >
                {/if}
              </span>
              <span class="flex items-center gap-2">
                <span class="line-clamp-2 min-w-0 flex-1 text-sm text-muted-foreground"
                  >{item.request ? "Wants to message you" : (item.preview ?? "")}</span
                >
                {#if item.unread > 0}
                  <span
                    class="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground"
                    ><span class="sr-only">,</span>{item.unread}<span class="sr-only"> new</span></span
                  >
                {/if}
              </span>
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

{#snippet windowTitle()}
  {#if other !== null}
    <Avatar {names} chatId={other} />
    <span class="flex min-w-0 flex-col">
      <span class="truncate font-medium"><PersonName {names} chatId={other} /></span>
      {#if !phone}<span class="text-xs font-normal text-muted-foreground">Messages</span>{/if}
    </span>
  {/if}
{/snippet}

{#snippet openInTab()}
  {#if dock}
    <Button variant="ghost" size="icon-sm" class="pointer-coarse:size-12" href="/" target="_blank" rel="noopener">
      <Icon name="external" size={20} label="Open messages in a tab" />
    </Button>
  {/if}
{/snippet}

{#snippet windowBody()}
  {#if open !== null}
    {#key open}
      <Conversation {conversations} {names} id={open} {drafts} onDeclined={closeWindow} />
    {/key}
  {:else if asking !== null}
    <div class="flex flex-1 flex-col gap-4 p-4">
      <p>Messages are end-to-end encrypted. Send a request first; you can write to each other once it is accepted.</p>
      {#if problem !== null}
        <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
      {/if}
      <Button class="self-start" disabled={starting} onclick={sendRequest}>
        {starting ? "Sending…" : "Send a request"}
      </Button>
    </div>
  {/if}
{/snippet}

{#if dock}
  <div class="relative size-full">
    {#if menu}
      <DockMenu onClose={closeMenu}>{@render rowList()}</DockMenu>
    {/if}
    {#if windowState !== "none"}
      {#if minimised && other !== null}
        <button
          bind:this={tabRef}
          type="button"
          data-dock-chrome
          class={[
            "flex items-center gap-3 overflow-hidden rounded-xl border bg-card px-3 text-left text-card-foreground shadow-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            menu ? "absolute right-5.5 bottom-4 h-16 w-72" : "size-full",
          ]}
          onclick={restore}
        >
          <Avatar {names} chatId={other} />
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-sm font-medium"
              ><PersonName {names} chatId={other} />{#if tabNote !== null}<span
                  class="font-normal text-muted-foreground">&nbsp;· {tabNote}</span
                >{/if}</span
            >
            {#if tabNote === null}<span class="text-xs text-muted-foreground">Open conversation</span>{/if}
          </span>
        </button>
      {/if}
      <!-- Kept while minimised, hidden, so the scroll and the composer come back as they were. -->
      <DockWindow
        bind:ref={windowRef}
        title={windowTitle}
        actions={openInTab}
        floating={menu}
        hidden={minimised}
        {phone}
        onBack={phone ? back : undefined}
        onMinimise={minimise}
        onClose={closeWindow}
      >
        {@render windowBody()}
      </DockWindow>
    {/if}
  </div>
{:else}
  <div class="flex min-h-0 flex-1 gap-4">
    <nav
      aria-labelledby="messages-heading"
      class={["flex w-full flex-col gap-3 md:w-80 md:shrink-0", windowState !== "none" && "max-md:hidden"]}
    >
      <h1 id="messages-heading" class="px-3 text-lg font-medium">Messages</h1>
      {@render rowList()}
    </nav>
    {#if windowState !== "none"}
      <div class="flex min-h-[min(35rem,80dvh)] flex-1">
        <DockWindow title={windowTitle} onBack={back}>{@render windowBody()}</DockWindow>
      </div>
    {:else}
      <p class="hidden flex-1 items-center justify-center text-sm md:flex">Choose a conversation.</p>
    {/if}
  </div>
{/if}
