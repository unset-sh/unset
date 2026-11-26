<!--
  The command palette: Bits UI Command, styled by brand through shadcn-svelte's command components, in a dialog
  (Alex, 2026-11-26). Composed as brand's command-dialog.svelte and command-group.svelte compose it (packages/brand/
  site/gallery/src/lib/registry/ui/command/ at brand v0.1.1); those two files are not copied because they do not
  type-check under web's `exactOptionalPropertyTypes`.

  What it offers comes from #lib/shell/commands.ts: pages to go to, and commands to run. A command posts a real form
  to its route, which checks its own policy. One with choices (Theme) opens them in place of the list; Backspace in
  an empty box goes back. Search of people and posts is not built yet, so a query nothing matches says it is coming.
  Filtering is ours (`shouldFilter={false}`, https://bits-ui.com/docs/components/command, bits-ui 2.20.6), so the
  prefix decides the group, not a fuzzy score. Choices open in place as in that page's view example (Backspace in an
  empty box goes back); one level is all a command needs today.
-->
<script lang="ts">
  import { Icon } from "#lib/components/icon/index.js";
  import Command from "#lib/components/ui/command/command.svelte";
  import CommandEmpty from "#lib/components/ui/command/command-empty.svelte";
  import CommandInput from "#lib/components/ui/command/command-input.svelte";
  import CommandItem from "#lib/components/ui/command/command-item.svelte";
  import CommandLinkItem from "#lib/components/ui/command/command-link-item.svelte";
  import CommandList from "#lib/components/ui/command/command-list.svelte";
  import CommandSeparator from "#lib/components/ui/command/command-separator.svelte";
  import CommandShortcut from "#lib/components/ui/command/command-shortcut.svelte";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { Kbd } from "#lib/components/ui/kbd/index.js";
  import {
    type Action,
    type Command as Cmd,
    commandsFor,
    GROUPS,
    matches,
    type Menu,
    parseQuery,
    rowsFor,
  } from "#lib/shell/commands.ts";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { isTheme, type Theme } from "#lib/theme.ts";
  import { enhance } from "$app/forms";
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Command as CommandPrimitive } from "bits-ui";
  import type { SubmitFunction } from "$app/forms";

  let { open = $bindable(false), signedIn }: { open?: boolean; signedIn: boolean } = $props();

  const commands = $derived(commandsFor(signedIn));
  /** Every command that posts a form, menus' included, so each has its form. */
  const actions = $derived(
    (function flat(list: readonly Cmd[]): Action[] {
      return list.flatMap((command) =>
        "items" in command ? flat(command.items) : "action" in command ? [command] : [],
      );
    })(commands),
  );

  let query = $state("");
  // A stack of opened views, as Bits UI's own demo keeps (https://bits-ui.com/docs/components/command): picking a command
  // with choices pushes it, Backspace in an empty box pops it. Choices are leaves today, so it is one deep.
  let views = $state<(Action | Menu)[]>([]);
  /** The command whose choices are open, in place of the list. */
  const within = $derived(views.at(-1) ?? null);
  /** The theme this page wears, to mark it among Theme's choices. */
  let worn = $state<string | undefined>(undefined);

  const parsed = $derived(parseQuery(query));
  const groups = $derived(
    GROUPS.filter((group) => parsed.group === undefined || parsed.group === group.id)
      .map((group) => ({
        ...group,
        rows: rowsFor(commands, parsed.text).filter((row) => row.command.group === group.id),
      }))
      .filter((group) => group.rows.length > 0),
  );
  /** An opened menu's rows, or an opened command's choices, matched on the text as typed. */
  const inner = $derived(within !== null && "items" in within ? rowsFor(within.items, query.trim()) : []);
  const choices = $derived(
    (within !== null && "choose" in within ? (within.choose?.choices ?? []) : []).filter((choice) =>
      matches(choice, query.trim()),
    ),
  );
  const nothing = $derived(within === null ? groups.length === 0 : inner.length + choices.length === 0);
  /** The first row shown, which the highlight goes back to whenever the rows change under it. */
  const first = $derived(
    within === null
      ? (groups[0]?.rows[0]?.command.id ?? "")
      : (inner[0]?.command.id ?? `${within.id}:${choices[0]?.value ?? ""}`),
  );
  // A writable $derived: the arrow keys move it, and new rows put it back on the first (Svelte 5.25+).
  let highlighted = $derived(first);

  const forms: Record<string, HTMLFormElement | undefined> = $state({});
  const fields: Record<string, HTMLInputElement | undefined> = $state({});

  /** Bits UI calls this only for a change it makes (Escape, a click outside), so our own closing goes through it too. */
  function changed(next: boolean): void {
    if (next) return;
    query = "";
    views = [];
  }
  function close(): void {
    open = false;
    changed(false);
  }

  function run(command: Cmd): void {
    if ("route" in command) return close();
    if ("items" in command || command.choose !== undefined) {
      views.push(command);
      worn = document.documentElement.dataset.theme;
      query = "";
      return;
    }
    forms[command.id]?.requestSubmit();
  }

  function choose(command: Action, value: string): void {
    const field = fields[command.id];
    if (field === undefined) return;
    field.value = value;
    close();
    forms[command.id]?.requestSubmit();
  }

  function back(event: KeyboardEvent): void {
    if (event.key !== "Backspace" || within === null || query !== "") return;
    event.preventDefault();
    views.pop();
  }

  /**
   * A choice is posted with SvelteKit's `enhance` (https://svelte.dev/docs/kit/form-actions#Progressive-enhancement),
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

<!-- Each command's form, outside the dialog so it outlives it. Sign out navigates, as the account page's form does. -->
{#each actions as command (command.id)}
  {#if command.choose === undefined}
    <form method="POST" action={command.action} hidden bind:this={forms[command.id]}></form>
  {:else}
    <form method="POST" action={command.action} hidden bind:this={forms[command.id]} use:enhance={submitted}>
      <input type="hidden" name={command.choose.field} bind:this={fields[command.id]} />
    </form>
  {/if}
{/each}

{#snippet item(command: Cmd, label: string)}
  {#if "route" in command}
    <!-- A link drawn as a row, not as text: the foreground colour and no underline, as the shell's menus. -->
    <CommandLinkItem
      class="text-foreground no-underline"
      value={command.id}
      href={resolve(command.route)}
      onSelect={() => run(command)}
    >
      <Icon name={command.icon} />{label}
    </CommandLinkItem>
  {:else}
    <CommandItem value={command.id} onSelect={() => run(command)}>
      <Icon name={command.icon} />{label}
      <!-- In the shortcut slot, which ends the row and stands in for the item's hidden check mark. -->
      {#if "items" in command || command.choose !== undefined}<CommandShortcut><Icon name="next" /></CommandShortcut
        >{/if}
    </CommandItem>
  {/if}
{/snippet}

<Dialog.Root bind:open onOpenChange={changed}>
  <Dialog.Header class="sr-only">
    <Dialog.Title>{T.search}</Dialog.Title>
    <Dialog.Description>{T.searchSoon}</Dialog.Description>
  </Dialog.Header>
  <Dialog.Content class="cn-command-dialog top-1/3 translate-y-0 overflow-hidden p-0" showCloseButton={false}>
    <Command shouldFilter={false} bind:value={highlighted} label={T.search}>
      <CommandInput placeholder={within?.label ?? T.search} bind:value={query} onkeydown={back} />
      <CommandList>
        {#if nothing}
          <CommandEmpty forceMount>{parsed.text === "" ? T.searchSoon : T.noMatch}</CommandEmpty>
        {/if}
        {#if within !== null}
          {@const command = within}
          <CommandPrimitive.Group class="cn-command-group" value={command.id}>
            <CommandPrimitive.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
              {command.label}
            </CommandPrimitive.GroupHeading>
            <CommandPrimitive.GroupItems>
              {#each inner as row (row.command.id)}{@render item(row.command, row.label)}{/each}
              {#if "choose" in command}
                {#each choices as choice (choice.value)}
                  <CommandItem
                    value={`${command.id}:${choice.value}`}
                    data-checked={worn === choice.value}
                    onSelect={() => choose(command, choice.value)}
                  >
                    {choice.label}
                  </CommandItem>
                {/each}
              {/if}
            </CommandPrimitive.GroupItems>
          </CommandPrimitive.Group>
        {:else}
          {#each groups as group, index (group.id)}
            {#if index > 0}<CommandSeparator forceMount />{/if}
            <CommandPrimitive.Group class="cn-command-group" value={group.id}>
              <CommandPrimitive.GroupHeading
                class="flex items-center justify-between px-2 py-1.5 text-xs font-medium text-muted-foreground"
              >
                {group.heading}<Kbd aria-hidden="true">{group.prefix}</Kbd>
              </CommandPrimitive.GroupHeading>
              <CommandPrimitive.GroupItems>
                {#each group.rows as row (row.command.id)}{@render item(row.command, row.label)}{/each}
              </CommandPrimitive.GroupItems>
            </CommandPrimitive.Group>
          {/each}
        {/if}
      </CommandList>
    </Command>
  </Dialog.Content>
</Dialog.Root>
