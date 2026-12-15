<!--
  The conversations: the recent-chat rows and one open conversation. A Message link (`/dm/<did>`, `?with=<did>`, or the
  shell's open) opens the conversation already had with that person, or offers a request, which makes the room only on
  that press and can carry one short intro. A member the door does not answer for reads the same as one who cannot be
  messaged, so the page never says whether someone has chat.
  In the box (`dock`) the rows are the menu (dock-menu.svelte) and the conversation is one window (dock-window.svelte)
  that minimises to a tab and keeps each conversation's unsent text. The window's options menu holds Verify, Block and
  Report. This component reports what it shows to the shell (`box.layout`); nothing of a conversation crosses. In a tab,
  the rows and the conversation sit side by side, one at a time on a narrow screen.
-->
<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import { tick } from "svelte";
  import {
    ago,
    type Conversation as Item,
    type ConversationId,
    type Conversations,
    INTRO_MAX,
    type Partner,
    type Safety,
  } from "../../../domain/conversations.ts";
  import type { DockLayout, DockWindow as WindowState } from "../../../domain/dock.ts";
  import { isFriend } from "../../../domain/door.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import Avatar from "./avatar.svelte";
  import ResetNotice from "./reset-notice.svelte";
  import Conversation from "./conversation.svelte";
  import DockMenu from "./dock-menu.svelte";
  import DockWindow from "./dock-window.svelte";
  import PersonName from "./person-name.svelte";
  import { coarsePointer } from "../../pointer.ts";

  let {
    conversations,
    names,
    openWith,
    openAt,
    dock,
    box = null,
    blocks = null,
    history = null,
    menu = $bindable(false),
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<Partner | null>;
    /**
     * A Message link's chat id, "not_found", "rate_limited", "new_member_limit", or null; `openAt` tells one press of
     * the link from the next.
     */
    openWith: string | null;
    openAt: number;
    dock: boolean;
    /** The box's line to the shell (boot.ts Box); null in a tab. */
    box?: { readonly layout: (layout: DockLayout) => void; readonly blocked: () => void } | null;
    /** unset.sh's Settings › Blocked and muted, where a block is lifted; null without unset.sh's origin. */
    blocks?: string | null;
    history?: string | null;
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
  let intro = $state("");
  let problem: string | null = $state(null);
  let now = $state(Date.now());
  let windowRef: HTMLElement | undefined = $state();
  /** The window's options menu: open, and whether its last Verify could not start. */
  let options = $state(false);
  let optionsTrigger: HTMLElement | null = $state(null);
  let verifyFailed = $state(false);
  /** The block or report panel in the open conversation. */
  let safety: Safety | null = $state(null);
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

  const REFUSALS = {
    not_found: "This member cannot be messaged.",
    rate_limited: "Too many tries, wait a minute.",
    new_member_limit:
      "As a new member you can start a conversation only with people who follow you. Settings › Account on unset.sh shows how to lift this.",
  } as const;

  $effect(() => {
    void openAt;
    const chatId = openWith;
    if (chatId === null) return;
    if (chatId === "not_found" || chatId === "rate_limited" || chatId === "new_member_limit") {
      problem = REFUSALS[chatId];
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
    options = false;
    safety = null;
    open = id;
    asking = null;
    problem = null;
    minimised = false;
    menu = false;
    // Into the window: its composer when it has one.
    void tick().then(() => (coarsePointer() ? windowRef : (document.getElementById("composer") ?? windowRef))?.focus());
  }

  /** Back to the rows: in the box, the menu (the window closes on a phone and stays on a wider screen). */
  function back() {
    const was = open;
    if (!dock) {
      // The open row, or the first one when it has gone.
      void tick().then(() =>
        (
          document.querySelector<HTMLElement>(`[data-chat="${CSS.escape(was ?? "")}"]`) ??
          document.querySelector<HTMLElement>("[data-chat]")
        )?.focus(),
      );
    }
    if (!dock || phone) {
      open = null;
      asking = null;
    }
    if (dock) menu = true;
  }

  function closeWindow() {
    safety = null;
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
    const started = await conversations.start(asking, intro);
    starting = false;
    if (started === null) problem = `The ${friend ? "message" : "request"} could not be sent. Try again in a moment.`;
    else {
      intro = "";
      select(started);
    }
  }

  async function verify() {
    if (open === null) return;
    verifyFailed = !(await conversations.verify(open));
    if (!verifyFailed) options = false;
  }

  const other = $derived(openItem?.with ?? asking);
  const friend = $derived(asking !== null && isFriend(asking));
  /** The minimised tab's note: "N new" first, then "Draft", else none ("Open conversation" below the name). */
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
            data-chat={item.id}
            onclick={() => select(item.id)}
          >
            <Avatar {names} chatId={item.with} />
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex items-center gap-2">
                <span class="flex min-w-0 flex-1 items-center gap-1 text-sm font-medium"
                  ><span class="truncate"><PersonName {names} chatId={item.with} /></span>{#if item.verified}<Icon
                      name="tabler:circle-check"
                      size={16}
                      class="shrink-0 text-muted-foreground"
                      label="Verified"
                    />{/if}</span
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
      <span class="flex items-center gap-1 font-medium"
        ><span class="truncate"><PersonName {names} chatId={other} /></span>{#if openItem?.verified}<Icon
            name="tabler:circle-check"
            size={16}
            class="shrink-0"
            label="Verified"
          />{/if}</span
      >
      <span class="truncate text-xs font-normal text-muted-foreground"
        >{#await names(other) then partner}{#if partner?.handle !== undefined}@{partner.handle}{:else if !phone}Messages{/if}{/await}</span
      >
    </span>
  {/if}
{/snippet}

{#snippet windowActions()}
  {#if openItem !== undefined}
    <!-- A plain disclosure: ui's dropdown menu sets inline styles, which this page's rules refuse. -->
    <div
      class="relative"
      onkeydown={(event) => {
        if (event.key !== "Escape" || !options) return;
        options = false;
        optionsTrigger?.focus();
      }}
      role="presentation"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        class="pointer-coarse:size-12"
        aria-expanded={options}
        aria-controls="conversation-options"
        bind:ref={optionsTrigger}
        onclick={() => {
          options = !options;
          verifyFailed = false;
        }}
      >
        <Icon name="more" size={20} label="Conversation options" />
      </Button>
      {#if options}
        <div
          id="conversation-options"
          class="absolute top-full right-0 z-30 mt-1 flex w-60 flex-col gap-1 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {#if !openItem.request}
            <Button variant="ghost" size="sm" class="justify-start" onclick={verify}>
              <Icon name="tabler:circle-check" size={16} />Verify <PersonName {names} chatId={openItem.with} />
            </Button>
            {#if verifyFailed}
              <p class="px-2 pb-1 text-xs text-muted-foreground" role="status">
                Verifying can't start now. Try again once you can write to each other.
              </p>
            {/if}
          {/if}
          <Button
            variant="ghost"
            size="sm"
            class="justify-start"
            onclick={() => ((safety = { kind: "block" }), (options = false))}
          >
            <Icon name="tabler:user-x" size={16} />Block <PersonName {names} chatId={openItem.with} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="justify-start"
            onclick={() => ((safety = { kind: "report", messageId: null }), (options = false))}
          >
            <Icon name="warning" size={16} />Report <PersonName {names} chatId={openItem.with} />
          </Button>
        </div>
      {/if}
    </div>
  {/if}
  {@render openInTab()}
{/snippet}

{#snippet openInTab()}
  {#if dock}
    <Button variant="ghost" size="icon-sm" class="pointer-coarse:size-12" href="/" target="_blank" rel="noopener">
      <Icon name="external" size={20} label="Open messages in a new tab" />
    </Button>
  {/if}
{/snippet}

{#snippet windowBody()}
  {#if open !== null}
    {#key open}
      <Conversation
        {conversations}
        {names}
        {blocks}
        {history}
        id={open}
        {drafts}
        onDeclined={closeWindow}
        onBlocked={() => box?.blocked()}
        bind:safety
      />
    {/key}
  {:else if asking !== null}
    <div class="flex flex-1 flex-col gap-4 p-4">
      <p>
        {friend
          ? "Messages are end-to-end encrypted. You're friends, so you can write to each other straight away."
          : "Messages are end-to-end encrypted. Send a request first; you can write to each other once it is accepted."}
      </p>
      {#await names(asking) then partner}
        {#if partner?.keyResetAt !== undefined && !conversations.resetReviewed(asking, partner.keyResetAt)}
          <ResetNotice {names} chatId={asking} at={partner.keyResetAt} />
        {/if}
      {/await}
      <div class="flex flex-col gap-2">
        <Label for="intro">{friend ? "Message" : "Say what it's about (optional)"}</Label>
        <Textarea id="intro" bind:value={intro} maxlength={INTRO_MAX} rows={3} aria-describedby="intro-count" />
        <p id="intro-count" class="self-end text-xs text-muted-foreground">{intro.length}/{INTRO_MAX}</p>
      </div>
      {#if problem !== null}
        <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
      {/if}
      <Button class="self-start" disabled={starting} onclick={sendRequest}>
        {starting ? "Sending…" : friend ? "Send" : "Send a request"}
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
        actions={windowActions}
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
        <DockWindow title={windowTitle} actions={windowActions} onBack={back}>{@render windowBody()}</DockWindow>
      </div>
    {:else}
      <p class="hidden flex-1 items-center justify-center text-sm md:flex">Choose a conversation.</p>
    {/if}
  </div>
{/if}
