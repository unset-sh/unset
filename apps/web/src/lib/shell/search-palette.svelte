<!--
  Search, in two forms that share one palette: `bar` is the top bar's field, whose matches open under it; `dialog` is the
  palette Ctrl+K / Cmd+K and the phone's search button open. Bits UI's Command supplies filtering, ranking and keyboard
  selection; item values are the displayed labels. Every entry opens a page, posts a form to its route, or runs an action
  the open page offers (commands.ts `getPageActions`). For a member, "Find people named …" opens /explore, and after a
  pause people come from /search/people; "Search the web for …" sends words out only when picked. A live answer never
  navigates: a redirect or refusal shows as a line in the palette.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { hasName, profileName } from "#lib/profile/path.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import PageActionItem from "#lib/shell/page-action-item.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import Command from "@unset-sh/ui/components/ui/command/command.svelte";
  import CommandEmpty from "@unset-sh/ui/components/ui/command/command-empty.svelte";
  import CommandInput from "@unset-sh/ui/components/ui/command/command-input.svelte";
  import * as InputGroup from "@unset-sh/ui/components/ui/input-group/index.js";
  import { Kbd, KbdGroup } from "@unset-sh/ui/components/ui/kbd/index.js";
  import CommandItem from "@unset-sh/ui/components/ui/command/command-item.svelte";
  import CommandLinkItem from "@unset-sh/ui/components/ui/command/command-link-item.svelte";
  import CommandList from "@unset-sh/ui/components/ui/command/command-list.svelte";
  import CommandSeparator from "@unset-sh/ui/components/ui/command/command-separator.svelte";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import {
    type Action,
    type Command as Cmd,
    commandsFor,
    filterFor,
    GROUPS,
    type PageAction,
    getPageActions,
    parseSearch,
    PEOPLE_MIN_CHARS,
    PEOPLE_PAUSE_MS,
    personValue,
    WEB_VALUE,
    webWords,
  } from "#lib/shell/commands.ts";
  import { messageForString } from "#lib/errors/index.ts";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { isTheme, wearTheme } from "#lib/theme.ts";
  import { enhance } from "$app/forms";
  import { refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { staticRoute } from "#lib/static-route.ts";
  import { Command as CommandPrimitive } from "bits-ui";
  import { getAbortSignal, tick } from "svelte";
  import type { SubmitFunction } from "$app/forms";

  let {
    open = $bindable(false),
    signedIn,
    variant = "dialog",
    shortcut = "Ctrl",
  }: { open?: boolean; signedIn: boolean; variant?: "dialog" | "bar"; shortcut?: string } = $props();

  const pageActions = getPageActions();
  const commands = $derived([...commandsFor(signedIn), ...pageActions.list()]);
  const actions = $derived(commands.filter((command): command is Action => "action" in command));
  const groups = $derived(
    GROUPS.map((group) => ({ ...group, items: commands.filter((command) => command.group === group.id) })).filter(
      (group) => group.items.length > 0,
    ),
  );
  const filter = $derived(filterFor(commands));
  let search = $state("");
  let count = $state(0);
  const help = $derived(parseSearch(search).group === "help");

  type Person = { did: string; handle?: string; lastHandle?: string; displayName?: string; avatar?: string };
  /** What to search for: a member's search with no prefix. */
  const words = $derived(signedIn ? webWords(search) : "");
  /** The last live answer, for the words it answered. */
  let found = $state<{ words: string; people: Person[] } | { words: string; error: string } | null>(null);
  const live = $derived(found?.words === words ? found : null);
  const webPage = $derived(`${resolve("/(app)/search")}?${new URLSearchParams({ q: words })}`);
  const peoplePage = $derived(`${resolve("/(app)/explore")}?${new URLSearchParams({ q: words })}`);

  // Each change of words, and closing, cancels the search waiting or running for the old ones, so only a pause in an open
  // palette sends one.
  $effect(() => {
    const query = words;
    if (!open || query.length < PEOPLE_MIN_CHARS) return;
    const signal = getAbortSignal();
    const lookUp = async () => {
      try {
        // A gate's redirect is not followed: the palette says so and the member stays where they are.
        const response = await fetch(`/search/people?${new URLSearchParams({ q: query })}`, {
          signal,
          redirect: "manual",
        });
        signal.throwIfAborted();
        if (response.type === "opaqueredirect") {
          found = { words: query, error: T.peopleNeedsAccount };
          return;
        }
        const text = await response.text();
        signal.throwIfAborted();
        let body: { results?: Person[]; error?: string } = {};
        try {
          body = JSON.parse(text) as typeof body;
        } catch {
          // The gate refuses in plain text: its catalog code.
          body = { error: text.trim() };
        }
        found = Array.isArray(body.results)
          ? { words: query, people: body.results }
          : { words: query, error: messageForString(body.error ?? "people.unavailable") };
      } catch {
        if (!signal.aborted) found = { words: query, error: messageForString("people.unavailable") };
      }
    };
    const timer = setTimeout(() => void lookUp(), PEOPLE_PAUSE_MS);
    return () => clearTimeout(timer);
  });

  /**
   * Takes an element out of the page with the block that made it. Bits UI ranks by moving groups and rows to the end of
   * their list (bits-ui 2.20.6 command.svelte.js `#sort`), out of the range of siblings Svelte removes a block by.
   */
  const leavesWithBlock = (moved: Element) => () => moved.remove();

  let bar = $state<HTMLElement | null>(null);
  let barInput = $state<HTMLInputElement | null>(null);
  const listed = $derived(variant === "bar" && open && search.trim() !== "");

  function close(): void {
    open = false;
    if (variant === "bar") {
      search = "";
      barInput?.blur();
    }
  }
  /** The bar's list stays open while focus is anywhere in it, and closes when focus leaves. */
  function left(event: FocusEvent): void {
    if (!(event.relatedTarget instanceof Node) || !bar?.contains(event.relatedTarget)) open = false;
  }

  function run(command: Action): void {
    close();
    const form = document.getElementById(`palette-${command.id}`);
    if (form instanceof HTMLFormElement) form.requestSubmit();
  }

  /** The page's action that waits for the palette to close, so a dialog it opens is not left to the palette's focus. Opening the palette forgets it. */
  let pending: PageAction | null = null;
  function runOnPage(command: PageAction): void {
    pending = command;
    close();
    if (variant === "bar") afterClose();
  }
  /** Once the palette has closed and Bits UI has returned focus, the waiting page action runs. */
  function afterClose(): void {
    const command = pending;
    pending = null;
    if (command !== null) void tick().then(command.run);
  }

  /**
   * A theme is posted with `enhance` so the member stays on their page: on success the result is not handed to `update`,
   * which would navigate to the action's page. The saved theme is put on in place, as the gate draws it (hooks.server.ts
   * `themed`), and the page's data is loaded again. A refusal or error goes to the action's page, as a plain post would.
   */
  const submitted: SubmitFunction = ({ formData }) => {
    const theme = formData.get("theme");
    return async ({ result, update }) => {
      if (result.type !== "success" || !isTheme(theme)) return update();
      wearTheme(theme);
      await refreshAll();
    };
  };
</script>

<!-- Forms outlive the dialog, and the bar submits the dialog's. Sign out navigates; theme actions stay on the page. -->
{#if variant === "dialog"}
  {#each actions as command (command.id)}
    {#if "theme" in command}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened(command.action)}
        hidden
        id="palette-{command.id}"
        use:enhance={submitted}
      >
        <input type="hidden" name="theme" value={command.theme} />
      </form>
    {:else}
      <form method="POST" autocomplete="off" action={asOpened(command.action)} hidden id="palette-{command.id}"></form>
    {/if}
  {/each}
{/if}

{#snippet item(command: Cmd)}
  {#if "route" in command}
    <CommandLinkItem
      value={command.label}
      keywords={command.keywords ?? []}
      href={resolve(...staticRoute(command.route))}
      onSelect={close}
    >
      <Icon name={command.icon} />{command.label}
    </CommandLinkItem>
  {:else if "run" in command}
    <PageActionItem {command} onSelect={() => runOnPage(command)} />
  {:else}
    <CommandItem value={command.label} keywords={command.keywords ?? []} onSelect={() => run(command)}>
      <Icon name={command.icon} />{command.label}
    </CommandItem>
  {/if}
{/snippet}

{#snippet results()}
  <!-- Said when the number of matches changes, which a screen reader does not otherwise hear. -->
  <div class="sr-only" role="status">
    {#if search !== "" && !help}{count === 1 ? "1 result" : `${count} results`}{/if}
  </div>
  <CommandList aria-label={T.results}>
    <CommandPrimitive.Viewport>
      <CommandEmpty>{help ? T.prefixHelp : T.noMatch}</CommandEmpty>
      {#each groups as group, index (group.id)}
        {#if index > 0}<CommandSeparator />{/if}
        <CommandPrimitive.Group class="cn-command-group" value={group.id}>
          <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
            {group.heading}
          </CommandPrimitive.GroupHeading>
          <CommandPrimitive.GroupItems>
            {#each group.items as command (command.id)}{@render item(command)}{/each}
          </CommandPrimitive.GroupItems>
        </CommandPrimitive.Group>
      {/each}
      {#if words !== ""}
        {#if groups.length > 0}<CommandSeparator />{/if}
        <CommandPrimitive.Group class="cn-command-group" value="people" {@attach leavesWithBlock}>
          <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
            {T.people}
          </CommandPrimitive.GroupHeading>
          <CommandPrimitive.GroupItems>
            <!-- The web-search value prefix, so it matches every search with no prefix as the web items do. -->
            <CommandLinkItem value="{WEB_VALUE}people" href={peoplePage} onSelect={close}>
              <Icon name="profile" />{T.findPeople(words)}
            </CommandLinkItem>
            <!-- Drawn until the next answer, though only the words they were found for show them: Bits UI ranks a group by
              the last score of every row it had, so a row has to be scored as no match before it goes. -->
            {#if found !== null && "people" in found}
              {@const foundFor = found.words}
              {#each found.people as person (personValue(foundFor, person.did))}
                {@const actor = person.handle ?? person.did}
                <div class="contents" {@attach leavesWithBlock}>
                  <CommandLinkItem
                    value={personValue(foundFor, person.did)}
                    keywords={[person.displayName, person.handle].filter((name) => name !== undefined)}
                    href={resolve("/(app)/@[actor=actor]", { actor })}
                    onSelect={close}
                  >
                    <span class="relative flex size-6 shrink-0 overflow-hidden rounded-full">
                      <MemberAvatar did={person.did} size={24} avatar={person.avatar ?? null} class="size-6" />
                    </span>
                    <span class="flex min-w-0 flex-col">
                      <span class="flex min-w-0 items-center gap-1"
                        ><span dir="auto" class="truncate">{profileName(person)}</span><OfficialBadge
                          did={person.did}
                        /></span
                      >
                      {#if (person.handle ?? person.lastHandle) !== undefined && hasName(person)}
                        <span class="truncate text-xs text-muted-foreground">@{person.handle ?? person.lastHandle}</span
                        >
                      {/if}
                    </span>
                  </CommandLinkItem>
                </div>
              {/each}
            {/if}
            {#if live !== null}
              {#if "error" in live}<p class="px-2 py-1.5 text-sm text-muted-foreground">{live.error}</p>{/if}
            {:else if words.length >= PEOPLE_MIN_CHARS}
              <p class="px-2 py-1.5 text-sm text-muted-foreground">{T.peopleSearching}</p>
            {/if}
          </CommandPrimitive.GroupItems>
        </CommandPrimitive.Group>
        <CommandSeparator />
        <CommandPrimitive.Group class="cn-command-group" value="web" {@attach leavesWithBlock}>
          <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
            {T.web}
          </CommandPrimitive.GroupHeading>
          <CommandPrimitive.GroupItems>
            <CommandLinkItem value="{WEB_VALUE}page" href={webPage} onSelect={close}>
              <Icon name="search" />{T.searchWeb(words)}
            </CommandLinkItem>
          </CommandPrimitive.GroupItems>
        </CommandPrimitive.Group>
      {/if}
    </CommandPrimitive.Viewport>
  </CommandList>
{/snippet}

{#if variant === "bar"}
  <!-- Without script the field is a plain form that finds people on /explore. -->
  <form
    bind:this={bar}
    method="GET"
    action={resolve("/(app)/explore")}
    role="search"
    class="relative ml-auto w-70 max-w-85 min-w-38 shrink max-md:w-58 max-sm:hidden"
    onfocusin={() => (open = true)}
    onfocusout={left}
  >
    <Command
      label={T.search}
      {filter}
      class="overflow-visible bg-transparent p-0"
      onStateChange={(state: { filtered: { count: number } }) => (count = state.filtered.count)}
    >
      <InputGroup.Root class="h-8 rounded-md border-input bg-muted pointer-coarse:h-11">
        <CommandPrimitive.Input value={search} class="text-sm">
          {#snippet child({ props })}
            <InputGroup.Input
              {...props}
              aria-expanded={listed}
              onkeydown={(event: KeyboardEvent) => {
                // Escape clears the list but keeps the field, so the next words can be typed straight away.
                if (event.key === "Escape" && open) {
                  event.preventDefault();
                  open = false;
                  search = "";
                  return;
                }
                (props.onkeydown as ((event: KeyboardEvent) => void) | undefined)?.(event);
              }}
              oninput={() => (open = true)}
              id="search-field"
              name="q"
              placeholder={T.search}
              bind:value={search}
              bind:ref={barInput}
            />
          {/snippet}
        </CommandPrimitive.Input>
        <InputGroup.Addon><Icon name="search" size={16} /></InputGroup.Addon>
        {#if shortcut !== ""}
          <InputGroup.Addon align="inline-end" aria-hidden="true">
            <KbdGroup><Kbd>{shortcut}</Kbd><Kbd>K</Kbd></KbdGroup>
          </InputGroup.Addon>
        {/if}
      </InputGroup.Root>
      <div
        class={[
          "absolute top-full right-0 z-20 mt-1 w-md max-w-[calc(100vw-1rem)] rounded-xl border bg-popover p-1 text-popover-foreground shadow-md",
          !listed && "hidden",
        ]}
      >
        {@render results()}
      </div>
    </Command>
  </form>
{:else}
  <Dialog.Root bind:open>
    <Dialog.Content
      class="cn-command-dialog top-1/3 translate-y-0 overflow-hidden p-0"
      showCloseButton={false}
      onOpenAutoFocus={() => {
        pending = null;
        search = "";
      }}
      onCloseAutoFocus={afterClose}
    >
      <!-- Inside Content: Bits UI renders Title and Description unconditionally, so outside it a closed dialog would
           leave a level-2 heading in every page's reading order. -->
      <Dialog.Header class="sr-only">
        <Dialog.Title>{T.search}</Dialog.Title>
        <Dialog.Description>{T.searchHelp}</Dialog.Description>
      </Dialog.Header>
      <Command
        label={T.search}
        {filter}
        onStateChange={(state: { filtered: { count: number } }) => (count = state.filtered.count)}
      >
        <CommandInput placeholder={T.search} bind:value={search} />
        {@render results()}
      </Command>
    </Dialog.Content>
  </Dialog.Root>
{/if}
