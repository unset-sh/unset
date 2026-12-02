<!--
  The command palette uses Bits UI 2.20.6's default filtering, ranking and keyboard selection
  (https://bits-ui.com/docs/components/command). Item values are the displayed labels; keywords add aliases.
  Viewport lets Command sort the groups and keeps the input's active-descendant linked to its selected item
  (bits-ui dist/bits/command/command.svelte.js, CommandRootState and CommandInputState).

  Brand's pinned wrappers provide the styling. Groups are composed as brand's command-group.svelte because its
  wrapper does not type-check under web's exactOptionalPropertyTypes. Every entry opens a page, posts a real
  form to its route, which checks its own policy, or runs an action the open page offers (commands.ts
  `offerPageAction`). For a member, a search with no prefix also offers people and the web: "Find people named …"
  opens /explore, "Search the web for …" opens /search, and once typing pauses (commands.ts WEB_MIN_CHARS, WEB_PAUSE_MS) the first results are fetched from
  /search/web and listed as links that send no referrer. Searching posts is not built yet.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import Command from "@unset-sh/ui/components/ui/command/command.svelte";
  import CommandEmpty from "@unset-sh/ui/components/ui/command/command-empty.svelte";
  import CommandInput from "@unset-sh/ui/components/ui/command/command-input.svelte";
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
    pageActions,
    parseSearch,
    WEB_MIN_CHARS,
    WEB_PAUSE_MS,
    WEB_VALUE,
    webWords,
  } from "#lib/shell/commands.ts";
  import { messageForString } from "#lib/errors/index.ts";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { isTheme, type Theme } from "#lib/theme.ts";
  import { enhance } from "$app/forms";
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { staticRoute } from "#lib/static-route.ts";
  import { Command as CommandPrimitive } from "bits-ui";
  import { tick } from "svelte";
  import type { SubmitFunction } from "$app/forms";

  let { open = $bindable(false), signedIn }: { open?: boolean; signedIn: boolean } = $props();

  const commands = $derived([...commandsFor(signedIn), ...pageActions()]);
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
  const forms: Record<string, HTMLFormElement | undefined> = $state({});

  type WebResult = { title: string; url: string; snippet: string };
  /** What to search the web for: a member's search with no prefix. */
  const words = $derived(signedIn ? webWords(search) : "");
  /** The last live answer, for the words it answered. */
  let web = $state<{ words: string; results: WebResult[] } | { words: string; error: string } | null>(null);
  const live = $derived(web?.words === words ? web : null);
  const webPage = $derived(`${resolve("/(app)/search")}?${new URLSearchParams({ q: words })}`);
  const peoplePage = $derived(`${resolve("/(app)/explore")}?${new URLSearchParams({ q: words })}`);

  // Each change of words cancels the search waiting or running for the old ones, so only a pause sends one.
  $effect(() => {
    const query = words;
    if (query.length < WEB_MIN_CHARS) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/search/web?${new URLSearchParams({ q: query })}`, {
          signal: controller.signal,
        });
        // A session that ended is sent to sign in; follow it there.
        if (response.redirected) return window.location.assign(response.url);
        const body = (await response.json()) as { results?: WebResult[]; error?: string };
        web = Array.isArray(body.results)
          ? { words: query, results: body.results }
          : { words: query, error: messageForString(body.error ?? "search.unavailable") };
      } catch {
        if (!controller.signal.aborted) web = { words: query, error: messageForString("search.unavailable") };
      }
    }, WEB_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  function close(): void {
    open = false;
  }

  function run(command: Action): void {
    close();
    forms[command.id]?.requestSubmit();
  }

  /**
   * The page's action that waits for the palette to close, so a dialog it opens is not left to the palette's focus.
   * Opening the palette forgets it, so a close that never reached `afterClose` cannot run it on a later close.
   */
  let pending: PageAction | null = null;
  function runOnPage(command: PageAction): void {
    pending = command;
    close();
  }
  /**
   * Once the palette has closed and Bits UI has given focus back to where it was (bits-ui 2.20.6 focus-scope
   * `#handleCloseAutoFocus`, which runs after this handler), the waiting page action runs.
   */
  function afterClose(): void {
    const command = pending;
    pending = null;
    if (command !== null) void tick().then(command.run);
  }

  /**
   * A theme is posted with SvelteKit's `enhance` (https://svelte.dev/docs/kit/form-actions#Progressive-enhancement),
   * so the member stays on their page: on success the result is not handed to `update`, which in kit 3.2 navigates to
   * the page the action belongs to (src/runtime/app/forms/client.js `fallback_callback`). The page was drawn in the
   * old theme by the server, so the saved theme is put on in place, as the gate draws it (hooks.server.ts `themed`),
   * and the page's data is loaded again in case it shows the theme. A refusal or error goes to the action's page, as
   * a plain form post would.
   */
  const submitted: SubmitFunction = ({ formData }) => {
    const theme = formData.get("theme");
    return async ({ result, update }) => {
      if (result.type !== "success" || !isTheme(theme)) return update();
      wear(theme);
      await invalidateAll();
    };
  };
  function wear(theme: Theme): void {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="color-scheme"]')
      ?.setAttribute("content", theme === "system" ? "light dark" : theme);
  }
</script>

<!-- Forms outlive the dialog. Sign out navigates; theme actions stay on the current page. -->
{#each actions as command (command.id)}
  {#if "theme" in command}
    <form method="POST" action={command.action} hidden bind:this={forms[command.id]} use:enhance={submitted}>
      <input type="hidden" name="theme" value={command.theme} />
    </form>
  {:else}
    <form method="POST" action={command.action} hidden bind:this={forms[command.id]}></form>
  {/if}
{/each}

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
    <CommandItem value={command.label} keywords={command.keywords ?? []} onSelect={() => runOnPage(command)}>
      <Icon name={command.icon} />{command.label}
    </CommandItem>
  {:else}
    <CommandItem value={command.label} keywords={command.keywords ?? []} onSelect={() => run(command)}>
      <Icon name={command.icon} />{command.label}
    </CommandItem>
  {/if}
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content
    class="cn-command-dialog top-1/3 translate-y-0 overflow-hidden p-0"
    showCloseButton={false}
    onOpenAutoFocus={() => (pending = null)}
    onCloseAutoFocus={afterClose}
  >
    <!-- Inside Content: Bits UI renders Title and Description unconditionally, so outside it a closed dialog would
         leave a level-2 heading in every page's reading order. -->
    <Dialog.Header class="sr-only">
      <Dialog.Title>{T.search}</Dialog.Title>
      <Dialog.Description>{T.searchSoon}</Dialog.Description>
    </Dialog.Header>
    <Command
      label={T.search}
      {filter}
      onStateChange={(state: { filtered: { count: number } }) => (count = state.filtered.count)}
    >
      <CommandInput placeholder={T.search} bind:value={search} />
      <!-- Said when the number of matches changes, which a screen reader does not otherwise hear. -->
      <div class="sr-only" role="status">
        {#if search !== "" && !help}{count === 1 ? "1 result" : `${count} results`}{/if}
      </div>
      <CommandList>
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
            <CommandPrimitive.Group class="cn-command-group" value="people">
              <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                {T.people}
              </CommandPrimitive.GroupHeading>
              <CommandPrimitive.GroupItems>
                <!-- The web-search value prefix, so it matches every search with no prefix as the web items do. -->
                <CommandLinkItem value="{WEB_VALUE}people" href={peoplePage} onSelect={close}>
                  <Icon name="profile" />{T.findPeople(words)}
                </CommandLinkItem>
              </CommandPrimitive.GroupItems>
            </CommandPrimitive.Group>
            <CommandSeparator />
            <CommandPrimitive.Group class="cn-command-group" value="web">
              <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                {T.web}
              </CommandPrimitive.GroupHeading>
              <CommandPrimitive.GroupItems>
                <CommandLinkItem value="{WEB_VALUE}page" href={webPage} onSelect={close}>
                  <Icon name="search" />{T.searchWeb(words)}
                </CommandLinkItem>
                {#if live !== null && "results" in live}
                  {#each live.results as result, index (index)}
                    <CommandLinkItem
                      value="{WEB_VALUE}{index}"
                      href={result.url}
                      rel="external noopener noreferrer nofollow"
                      referrerpolicy="no-referrer"
                      onSelect={close}
                    >
                      <span class="flex min-w-0 flex-col">
                        <span class="truncate">{result.title}</span>
                        <span class="truncate text-xs text-muted-foreground">{result.url}</span>
                      </span>
                    </CommandLinkItem>
                  {/each}
                {:else if live !== null}
                  <p class="px-2 py-1.5 text-sm text-muted-foreground">{live.error}</p>
                {:else if words.length >= WEB_MIN_CHARS}
                  <p class="px-2 py-1.5 text-sm text-muted-foreground">{T.webSearching}</p>
                {/if}
              </CommandPrimitive.GroupItems>
            </CommandPrimitive.Group>
          {/if}
        </CommandPrimitive.Viewport>
      </CommandList>
    </Command>
  </Dialog.Content>
</Dialog.Root>
