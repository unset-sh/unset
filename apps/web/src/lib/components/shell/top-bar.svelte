<!--
  The app shell's top bar (routes/(app)/+layout.svelte): the menu button, the wordmark, search, and at the right edge
  Create, Messages, Notifications and the account menu for a member, or Sign in for a visitor, with the panels they
  open. It stays at the top while the page scrolls. Every menu is a native popover:
  it opens from its button with no script, closes on Escape or a click outside, and gives focus back to its button
  (https://html.spec.whatwg.org/multipage/popover.html). Clicking the search field lets the member type in it, with
  matches listed under it; Ctrl+K / Cmd+K and the phone's search button open the Command palette (search-palette.svelte).
  Both need SvelteKit's client: the shell's pages run it (routes/(app)/+layout.ts). Without script, the field finds
  people on /explore and the phone's button opens a panel with the same plain form.
-->
<script lang="ts">
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { NativePopover } from "@unset-sh/ui/components/native-popover/index.js";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { pendingSave, signOut } from "#lib/shell/unsaved.ts";
  import ChatDock from "./chat-dock.svelte";
  import { menuKeys } from "./menu-keys.ts";
  import SearchPalette from "./search-palette.svelte";
  import ShortcutsDialog from "./shortcuts-dialog.svelte";
  import ReadAloud from "./read-aloud.svelte";
  import { offerPageAction } from "#lib/shell/commands.ts";
  import { bareKey, goKey, type GoTarget, singleKeysOn } from "#lib/shell/shortcuts.ts";
  import { enhance } from "$app/forms";
  import { agoText, badgeText, timeText } from "#lib/notifications/view.ts";
  import type { NotificationView } from "#lib/notifications/view.ts";
  import { type ChatSetup, type Destination, type Shell, SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { resolve } from "$app/paths";
  import { staticRoute } from "#lib/static-route.ts";
  import { afterNavigate, goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import type { RouteId } from "$app/types";

  type Bell =
    | {
        readonly state: "ready";
        readonly entries: readonly NotificationView[];
        readonly count: number;
        readonly more: boolean;
      }
    | { readonly state: "unavailable" }
    | null;

  let {
    shell,
    ownActor = null,
    ownAvatar,
    bell,
    chatUnread = null,
    chatSetup = null,
  }: {
    shell: Shell;
    ownActor?: string | null;
    /** The avatar this browser just chose: its CID, null for the generated one, undefined when not known. */
    ownAvatar?: string | null | undefined;
    bell: Bell;
    chatUnread?: number | null;
    /** Where the member's messages setup stands (GET /me/chat/setup); null when it is not known. */
    chatSetup?: ChatSetup | null;
  } = $props();

  // Messages, with chat on: the box's count while it runs, else the server's; none when it is not known.
  let dock = $state<ChatDock>();
  const chatCount = $derived(dock?.unread() ?? chatUnread);
  // Until setup is ready, a "!" stays on Messages in place of the count (Figma desktop_setup_closed).
  const setupDue = $derived(chatSetup !== null && chatSetup !== "ready");
  const chatLabel = $derived(
    setupDue
      ? T.messagesSetup
      : chatCount !== null && chatCount > 0
        ? T.messagesWaiting(badgeText(chatCount))
        : T.messages,
  );
  const chatBadge = $derived(setupDue ? "!" : chatCount !== null && chatCount > 0 ? badgeText(chatCount) : null);
  let moreButton = $state<HTMLElement | null>(null);
  // Your profile opens in viewing mode; the page's pencil starts editing.
  const onOwnPage = $derived(
    ownActor !== null && page.data.profile?.did === ownActor && page.route.id?.endsWith("@[actor=actor]") === true,
  );

  const serverCount = $derived(bell?.state === "ready" ? bell.count : 0);
  // Opening the bell marks the server seen without reloading the page, which would close the panel.
  // The hidden marker names the newest entry too, so a later batch with the same count shows its badge again.
  let hidden = $state<{ count: number; newestId: string } | null>(null);
  const newest = $derived(bell?.state === "ready" ? bell.entries[0] : undefined);
  const waiting = $derived(hidden?.count === serverCount && hidden.newestId === newest?.id ? 0 : serverCount);
  const bellLabel = $derived(waiting > 0 ? `Notifications, ${badgeText(waiting)} waiting` : "Notifications");
  // On a phone Messages and Notifications sit under More, which carries both counts like the desktop badges.
  const moreCount = $derived(waiting + (setupDue ? 0 : (chatCount ?? 0)));
  const moreBadge = $derived(moreCount > 0 ? badgeText(moreCount) : setupDue ? "!" : null);
  const moreLabel = $derived(
    moreCount > 0 ? T.moreActionsWaiting(badgeText(moreCount)) : setupDue ? T.moreActionsSetup : T.moreActions,
  );
  // Entry times read as "12 min ago", fresh each time the bell opens.
  let now = $state(Date.now());
  let seenForm = $state<HTMLFormElement | undefined>();
  function holdForm(node: HTMLFormElement) {
    seenForm = node;
    return () => {
      if (seenForm === node) seenForm = undefined;
    };
  }

  // A client navigation keeps the layout, menus included, so an open menu closes once the new page is in, as the old
  // app's shell did (its Navigation.tsx, hidePopover on navigation).
  afterNavigate(() => {
    for (const open of document.querySelectorAll<HTMLElement>("[popover]:popover-open")) open.hidePopover();
  });

  /**
   * The search palette is open: from the phone's search button, or Ctrl+K / Cmd+K. The keys of one character ("/" for
   * the search field, "?" for the shortcuts, G and a letter to go somewhere) have the off switch WCAG 2.2 SC 2.1.4 asks
   * for, in the shortcuts dialog (#lib/shell/shortcuts.ts).
   */
  let searching = $state(false);
  /** The modifier the hint names: ⌘ on Apple devices, Ctrl everywhere else; empty until known, as pages drawn without script never know it. */
  let modifier = $state("");
  onMount(() => {
    modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  });
  function shortcut(event: KeyboardEvent): void {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      searching = !searching;
      return;
    }
    if (event.repeat || !bareKey(event) || !singleKeysOn()) return;
    const target = goKey(event.key);
    if (target !== undefined) {
      event.preventDefault();
      go(target);
    } else if (event.key === "?") {
      event.preventDefault();
      showingShortcuts = true;
    } else if (event.key === "/" && !event.shiftKey) {
      event.preventDefault();
      const field = document.getElementById("search-field");
      if (field !== null && field.offsetParent !== null) field.focus();
      else searching = true;
    }
  }

  let showingShortcuts = $state(false);
  function go(target: GoTarget): void {
    if (target === "home") void goto(resolve("/(app)/home"));
    else if (target === "explore") void goto(resolve("/(app)/explore"));
    else if (!shell.signedIn) return;
    else if (target === "notifications") void goto(resolve("/(app)/notifications"));
    else if (target === "pictures") void goto(resolve("/(app)/me/pictures"));
    else if (target === "settings") void goto(resolve("/(app)/settings"));
    else if (target === "page" && ownActor !== null) void goto(resolve("/(app)/@[actor=actor]", { actor: ownActor }));
    else if (target === "messages" && shell.chat !== null) window.location.assign(`${shell.chat}/`);
  }
  // Pages only the shell can name: the member's own page, and Messages while chat is on.
  $effect(() => {
    if (!shell.signedIn || ownActor === null) return;
    return offerPageAction({
      id: "your-page",
      group: "goto",
      label: T.yourProfile,
      icon: "profile",
      keywords: ["my page", "profile", "cards", "edit profile"],
      run: () => go("page"),
    });
  });
  $effect(() => {
    if (shell.chat === null) return;
    return offerPageAction({
      id: "messages",
      group: "goto",
      label: T.messages,
      icon: "comment",
      keywords: ["chat", "conversations", "inbox", "dm"],
      run: () => go("messages"),
    });
  });
  $effect(() =>
    offerPageAction({
      id: "shortcuts",
      group: "do",
      label: "Keyboard shortcuts",
      icon: "help",
      keywords: ["keys", "hotkeys", "keyboard"],
      run: () => (showingShortcuts = true),
    }),
  );
  /**
   * With script, the phone's search button opens the palette. Cancelling the click stops the button's own action, which
   * without script opens the plain search panel (https://html.spec.whatwg.org/multipage/popover.html).
   */
  function openSearch(event: MouseEvent): void {
    event.preventDefault();
    searching = true;
  }

  const SEARCH = "search-menu";
  const MENU = "core-menu";
  const CREATE = "create-menu";
  const ACTIONS = "actions-menu";
  const ACCOUNT = "account-menu";
  // Opened from inside More, a panel counts as More's child and so leaves it open; More closes first.
  const closeActions = () => document.getElementById(ACTIONS)?.hidePopover();

  /** The route a link points to is the page's own. */
  const current = (route: RouteId) => (page.route.id === route ? "page" : undefined);

  // The header's icon controls: 34px on a mouse, a 44px target on touch.
  const control = "pointer-coarse:size-11";
  // Every header panel: a native popover under the top bar, the popover surface, a title row, then rows.
  const panel = "fixed top-18 bottom-auto w-80 max-w-[calc(100vw-1rem)] gap-1 p-2 text-base max-sm:w-auto";
  // A menu row. A link row also takes brand's nav-link role, so it reads as a row, not as underlined text.
  const row =
    "flex items-center gap-3 rounded-md px-3 py-2 text-foreground pointer-coarse:min-h-11 hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-medium";

  // Sign out with unsaved edits asks first: save and sign out, sign out anyway, or keep editing (D006).
  let signOutForm = $state<HTMLFormElement>();
  let askingSave = $state(false);
  const saveFocus = focusReturn();
  let savingFirst = $state(false);
  function signingOut(event: SubmitEvent) {
    if (signOut.leaving || pendingSave() === null) return;
    event.preventDefault();
    saveFocus.from(document.querySelector<HTMLElement>(`[popovertarget="${ACCOUNT}"]`));
    askingSave = true;
  }
  function leave() {
    askingSave = false;
    signOut.leaving = true;
    signOutForm?.requestSubmit();
  }
  async function saveThenLeave() {
    savingFirst = true;
    const saved = (await pendingSave()?.()) ?? true;
    savingFirst = false;
    // A save that did not go through keeps the member signed in, with the page showing why and their edits.
    if (saved) leave();
    else askingSave = false;
  }
</script>

<svelte:window onkeydown={shortcut} />

{#snippet placeRow(item: Destination)}
  {#if item.route === undefined}{@render soonRow(item)}{:else}
    <li>
      <a class="{row} no-underline" href={resolve(...staticRoute(item.route))}
        ><Icon name={item.icon} size={20} /><span>{item.label}</span></a
      >
    </li>
  {/if}
{/snippet}

{#snippet soonRow(item: Destination)}
  <li>
    <button type="button" disabled class="{row} w-full text-muted-foreground opacity-60">
      <!-- One string for assistive technology, since a gap between two flex items reads as a space. -->
      <Icon name={item.icon} size={20} /><span aria-hidden="true">{item.label}</span>
      <Badge variant="outline" class="ml-auto" aria-hidden="true">{T.soon}</Badge><span class="sr-only"
        >{item.label}, {T.comingSoon}</span
      >
    </button>
  </li>
{/snippet}

{#snippet panelTitle(id: string, title: string, focusClose: boolean)}
  <div class="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
    <h2 id="{id}-title" class="font-semibold">{title}</h2>
    <!-- Not an IconButton: its tooltip opens on focus and Bits UI's escape layer then swallows Escape, so the
         popover would stay open. -->
    <Button
      variant="ghost"
      size="icon-sm"
      autofocus={focusClose}
      popovertarget={id}
      popovertargetaction="hide"
      class={control}
    >
      <Icon name="close" size={20} label="{T.close} {title}" />
    </Button>
  </div>
{/snippet}

<header class="sticky top-0 z-10 border-b bg-sidebar" data-shell-header>
  <div
    class="flex min-h-(--shell-header-height) items-center gap-4 px-5.5 max-md:gap-3 max-md:px-4 max-sm:gap-1.5 max-sm:px-2"
  >
    <div class="flex items-center gap-3.5 max-md:gap-2.5 max-sm:gap-1.5">
      <Button variant="outline" size="icon-sm" popovertarget={MENU} popovertargetaction="toggle" class={control}>
        <Icon name="menu" size={20} label={T.menu} />
      </Button>
      <a
        href={resolve("/(app)/home")}
        class="inline-flex min-h-6 items-center font-heading text-xl font-semibold pointer-coarse:min-h-11 tracking-[-0.04em] whitespace-nowrap text-foreground max-sm:text-lg"
        data-role="nav-link"
        aria-label={T.homeLabel}>{T.brandName}<span class="font-normal text-muted-foreground">{T.brandSuffix}</span></a
      >
    </div>
    <SearchPalette variant="bar" signedIn={shell.signedIn} shortcut={modifier} />
    <div class="flex items-center gap-2 max-sm:ml-auto max-sm:gap-1.5">
      <IconButton
        variant="outline"
        popovertarget={SEARCH}
        popovertargetaction="toggle"
        onclick={openSearch}
        class="{control} sm:hidden"
        icon="search"
        iconSize={20}
        label={T.search}
      />
      {#if shell.signedIn}
        <ReadAloud class={control} />
        <Button
          variant="outline"
          size="sm"
          popovertarget={CREATE}
          popovertargetaction="toggle"
          class="h-8 gap-1 px-2 pointer-coarse:h-11 max-sm:hidden"
        >
          <Icon name="add" size={20} label={T.create} /><Icon name="open" size={16} />
        </Button>
        {#if shell.chat !== null}
          <!-- A link to the chat page; with script it opens the chat box's menu instead (chat-dock.svelte). -->
          <IconButton
            variant="outline"
            href="{shell.chat}/"
            onclick={(event: MouseEvent) => dock?.toggle(event)}
            aria-expanded={dock?.menuOpen() ?? false}
            aria-label={chatLabel}
            class="{control} relative max-sm:hidden"
            icon="comment"
            iconSize={20}
            label={chatLabel}
          >
            {#if chatBadge !== null}
              <span
                class={[
                  "absolute -top-1 -right-1 flex items-center justify-center rounded-full bg-primary font-medium text-primary-foreground",
                  setupDue ? "size-4 text-[0.625rem]" : "h-5 min-w-5 px-1 text-xs",
                ]}
                aria-hidden="true">{chatBadge}</span
              >
            {/if}
          </IconButton>
        {/if}
        {#each shell.panels as button (button.id)}
          <IconButton
            variant="outline"
            popovertarget={button.id}
            popovertargetaction="toggle"
            class="{control} relative max-sm:hidden"
            icon={button.icon}
            iconSize={20}
            label={button.id === "notifications-menu" ? bellLabel : button.label}
          >
            {#if button.id === "notifications-menu" && waiting > 0}
              <span
                class="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium text-primary-foreground"
                aria-hidden="true">{badgeText(waiting)}</span
              >
            {/if}
          </IconButton>
        {/each}
        <!-- On a phone, Create, Messages and Notifications fold into one menu. -->
        <IconButton
          bind:ref={moreButton}
          variant="outline"
          popovertarget={ACTIONS}
          popovertargetaction="toggle"
          class="{control} relative sm:hidden"
          icon="more"
          iconSize={20}
          label={moreLabel}
        >
          {#if moreBadge !== null}
            <span
              class="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-medium text-primary-foreground"
              aria-hidden="true">{moreBadge}</span
            >
          {/if}
        </IconButton>
        <Button
          variant="outline"
          size="icon-sm"
          popovertarget={ACCOUNT}
          popovertargetaction="toggle"
          aria-labelledby="{ACCOUNT}-name"
          class="{control} relative rounded-full bg-muted"
        >
          <!-- Named by this text alone, so no reader that walks the content reads the avatar's glyphs as the name. -->
          <span id="{ACCOUNT}-name" class="sr-only">{T.accountMenu}</span>
          {#if ownActor === null}
            <Icon name="profile" size={20} />
          {:else}
            <MemberAvatar
              did={ownActor}
              size={32}
              class="size-full"
              {...ownAvatar === undefined ? {} : { avatar: ownAvatar }}
            />
          {/if}
        </Button>
      {:else}
        <Button
          variant="outline"
          size="sm"
          href={resolve("/login")}
          class="h-8 gap-1.5 px-2.5 text-foreground pointer-coarse:h-11"
        >
          <Icon name="profile" size={16} /><span>{T.signIn}</span>
        </Button>
      {/if}
    </div>
  </div>
</header>

<NativePopover
  id={MENU}
  aria-labelledby="{MENU}-title"
  onkeydown={menuKeys}
  class="{panel} right-auto left-3 max-sm:right-2 max-sm:left-2"
>
  {@render panelTitle(MENU, T.more, true)}
  <ul class="flex flex-col gap-1">
    {#each shell.menu as item (item.label)}{@render placeRow(item)}{/each}
  </ul>
</NativePopover>
<!-- Without script: what the phone's search button opens. -->
<NativePopover
  id={SEARCH}
  aria-labelledby="{SEARCH}-title"
  class="{panel} right-3 left-auto max-sm:right-2 max-sm:left-2"
>
  {@render panelTitle(SEARCH, T.search, true)}
  <form method="GET" action={resolve("/(app)/explore")} role="search" class="flex gap-2 px-3 pt-1 pb-3">
    <Input type="search" name="q" aria-label={T.findPeopleField} placeholder={T.findPeopleField} class="h-11" />
    <Button type="submit" class="h-11">{T.find}</Button>
  </form>
</NativePopover>
<SearchPalette bind:open={searching} signedIn={shell.signedIn} />
<ShortcutsDialog bind:open={showingShortcuts} {modifier} signedIn={shell.signedIn} />
{#if shell.chat !== null}<ChatDock bind:this={dock} origin={shell.chat} serverCount={chatUnread} />{/if}
{#if shell.signedIn}
  <NativePopover
    id={CREATE}
    aria-labelledby="{CREATE}-title"
    onkeydown={menuKeys}
    class="{panel} right-3 left-auto max-sm:right-2 max-sm:left-2"
  >
    {@render panelTitle(CREATE, T.create, true)}
    <ul class="flex flex-col gap-1">
      {#each shell.create as item (item.label)}{@render placeRow(item)}{/each}
    </ul>
  </NativePopover>
  {#each shell.panels as button (button.id)}
    {#if button.id === "notifications-menu"}
      <NativePopover
        id={button.id}
        aria-labelledby="{button.id}-title"
        class="{panel} right-3 left-auto max-sm:right-2 max-sm:left-2"
        onkeydown={menuKeys}
        ontoggle={(event) => {
          if (event.newState === "open") now = Date.now();
          if (event.newState !== "open" || newest === undefined) return;
          hidden = { count: serverCount, newestId: newest.id };
          seenForm?.requestSubmit();
        }}
      >
        {@render panelTitle(button.id, button.label, true)}
        {#if bell === null || bell.state === "unavailable"}
          <p class="px-3 pt-1 pb-3 text-sm text-muted-foreground">Notifications could not be loaded right now.</p>
        {:else if bell.entries.length === 0}
          <p class="px-3 pt-1 pb-3 text-sm text-muted-foreground">{button.empty}</p>
        {:else}
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            {#each bell.entries as entry (entry.id)}
              <li>
                <a class="{row} no-underline" href="{resolve('/(app)/notifications')}?n={entry.id}">
                  <Icon name={entry.icon} size={20} />
                  <span class="min-w-0">
                    <span class="block truncate {entry.seen ? 'text-muted-foreground' : 'font-medium'}"
                      >{entry.title}</span
                    >
                    <span class="block truncate text-xs text-muted-foreground">{entry.hint}</span>
                    <time class="text-xs text-muted-foreground" datetime={entry.sentAt} title={timeText(entry.sentAt)}
                      >{agoText(entry.sentAt, now)}</time
                    >
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        {/if}
        <ul class="flex flex-col gap-1 border-t pt-1">
          <li>
            <a class={row} href={resolve("/(app)/notifications")} data-role="nav-link">
              <Icon name="next" size={20} /><span>{button.all}</span>
            </a>
          </li>
        </ul>
        {#if newest !== undefined}
          <form
            method="POST"
            action="{resolve('/(app)/notifications')}?/seen"
            hidden
            {@attach holdForm}
            use:enhance={() => {
              return async ({ result }) => {
                if (result.type !== "success") hidden = null;
              };
            }}
          >
            <input type="hidden" name="upTo" value={newest.id} />
          </form>
        {/if}
      </NativePopover>
    {:else}
      <NativePopover
        id={button.id}
        aria-labelledby="{button.id}-title"
        class="{panel} right-3 left-auto max-sm:right-2 max-sm:left-2"
      >
        {@render panelTitle(button.id, button.label, true)}
        <p class="px-3 pt-1 pb-3 text-sm text-muted-foreground">{button.empty}</p>
      </NativePopover>
    {/if}
  {/each}
  <!-- Figma mobile_more: Messages first and highlighted, then Create and Notifications, then Close. -->
  <NativePopover
    id={ACTIONS}
    aria-labelledby="{ACTIONS}-title"
    onkeydown={menuKeys}
    class="fixed top-18 right-2 bottom-auto left-auto w-60 gap-2 text-base"
  >
    <h2 id="{ACTIONS}-title" class="pb-1 font-semibold">{T.moreActions}</h2>
    <ul class="flex flex-col gap-1">
      {#if shell.chat !== null}
        <li>
          <!-- With script it opens the chat box's menu, and focus comes back to More (chat-dock.svelte). -->
          <Button
            variant="outline"
            href="{shell.chat}/"
            rel="external"
            autofocus
            class="h-12 w-full"
            onclick={(event: MouseEvent) => {
              dock?.toggle(event, moreButton);
              if (event.defaultPrevented) document.getElementById(ACTIONS)?.hidePopover();
            }}>{chatLabel}</Button
          >
        </li>
      {/if}
      <li>
        <!-- Autofocus: focus belongs inside the menu it opens. -->
        <!-- svelte-ignore a11y_autofocus -->
        <button
          type="button"
          popovertarget={CREATE}
          popovertargetaction="show"
          onclick={closeActions}
          class="{row} w-full"
          autofocus={shell.chat === null}
        >
          <Icon name="add" size={20} /><span>{T.create}</span>
        </button>
      </li>
      {#each shell.panels as button (button.id)}
        <li>
          <button
            type="button"
            popovertarget={button.id}
            popovertargetaction="show"
            onclick={closeActions}
            class="{row} w-full"
          >
            <Icon name={button.icon} size={20} /><span
              >{button.id === "notifications-menu" ? bellLabel : button.label}</span
            >
          </button>
        </li>
      {/each}
    </ul>
    <Button variant="ghost" class="h-12 w-full" popovertarget={ACTIONS} popovertargetaction="hide">{T.close}</Button>
  </NativePopover>
  <NativePopover
    id={ACCOUNT}
    aria-labelledby="{ACCOUNT}-title"
    onkeydown={menuKeys}
    class="{panel} right-3 left-auto max-sm:right-2 max-sm:left-2"
  >
    {@render panelTitle(ACCOUNT, T.account, false)}
    <ul class="flex flex-col gap-1">
      <li>
        <!-- Autofocus: focus belongs inside the menu it opens, so Escape returns it to the button. -->
        <!-- svelte-ignore a11y_autofocus -->
        <a
          href={ownActor === null
            ? resolve("/(app)/settings/profile")
            : resolve("/(app)/@[actor=actor]", { actor: ownActor })}
          class={row}
          data-role="nav-link"
          autofocus
          aria-current={ownActor !== null ? (onOwnPage ? "page" : undefined) : current("/(app)/settings/profile")}
        >
          <Icon name="profile" size={20} /><span>{T.yourProfile}</span>
        </a>
      </li>
      <li>
        <a
          href={resolve("/(app)/me/pictures")}
          class={row}
          data-role="nav-link"
          aria-current={current("/(app)/me/pictures")}
        >
          <Icon name="carousel" size={20} /><span>{T.yourPictures}</span>
        </a>
      </li>
      <li>
        <a href={resolve("/(app)/settings")} class={row} data-role="nav-link">
          <Icon name="settings" size={20} /><span>{T.settings}</span>
        </a>
      </li>
    </ul>
    <form method="POST" action="/logout" class="mt-1 border-t pt-1" bind:this={signOutForm} onsubmit={signingOut}>
      <Button
        type="submit"
        variant="ghost"
        class="h-auto w-full justify-start gap-3 px-3 py-2 font-normal pointer-coarse:min-h-11"
      >
        <Icon name="signout" size={20} /><span>{T.signOut}</span>
      </Button>
    </form>
  </NativePopover>
{/if}

<AlertDialog.Root bind:open={askingSave}>
  <AlertDialog.Content onCloseAutoFocus={saveFocus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>Save your changes before signing out?</AlertDialog.Title>
      <AlertDialog.Description>This page has changes that are not saved yet.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={savingFirst}>Keep editing</AlertDialog.Cancel>
      <Button variant="outline" disabled={savingFirst} onclick={leave}>Sign out without saving</Button>
      <Button disabled={savingFirst} onclick={saveThenLeave}>{savingFirst ? "Saving…" : "Save and sign out"}</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
