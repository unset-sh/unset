<!--
  The rows of a context menu or dropdown menu from groups of actions (#lib/shell/context-menu.ts), separated by lines. A
  group with `checked` is a radio group, one with `on` checkbox rows; `columns` lays it out as brand's menu grid;
  `submenu` makes one row that opens its rows. A row's `shortcut` is hidden from assistive technology, as the keys work on the card, not in the menu.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as ContextMenu from "@unset-sh/ui/components/ui/context-menu/index.js";
  import * as DropdownMenu from "@unset-sh/ui/components/ui/dropdown-menu/index.js";
  import type { ContextAction, ContextGroup } from "#lib/shell/context-menu.ts";
  import { MediaQuery } from "svelte/reactivity";

  let {
    Menu,
    groups,
    run,
  }: {
    Menu: typeof ContextMenu | typeof DropdownMenu;
    groups: ContextGroup[];
    /** Runs a row's action; the caller decides what a refusal looks like. */
    run: (action: ContextAction) => void;
  } = $props();

  /** Where a submenu opens: beside its row on a wide screen, below it on a narrow one, where Bits UI's shift keeps it on screen. */
  const narrow = new MediaQuery("max-width: 40rem");

  /** The id of a grid group's heading, which names its radio group too. */
  const uid = $props.id();
  const headingId = (index: number) => `${uid}-heading-${index}`;
</script>

{#snippet radios(group: ContextGroup, index: number, inSub: boolean)}
  <Menu.RadioGroup
    value={group.actions.find((action) => action.checked)?.label ?? ""}
    aria-labelledby={!inSub && group.columns !== undefined && group.heading ? headingId(index) : undefined}
    aria-label={inSub ? group.heading : undefined}
    data-menu-grid={group.columns === undefined ? undefined : ""}
    data-columns={group.columns}
  >
    {#if !inSub && group.heading && group.columns === undefined}<Menu.GroupHeading>{group.heading}</Menu.GroupHeading
      >{/if}
    {#each group.actions as action (action.label)}
      <Menu.RadioItem
        value={action.label}
        aria-label={action.ariaLabel}
        disabled={action.disabled ?? false}
        closeOnSelect
        onSelect={() => run(action)}
      >
        {action.label}
      </Menu.RadioItem>
    {/each}
  </Menu.RadioGroup>
{/snippet}

{#snippet checkboxes(group: ContextGroup)}
  {#each group.actions as action (action.label)}
    <Menu.CheckboxItem
      checked={action.on ?? false}
      aria-label={action.ariaLabel}
      disabled={action.disabled ?? false}
      closeOnSelect
      onSelect={() => run(action)}
    >
      {action.label}
    </Menu.CheckboxItem>
  {/each}
{/snippet}

{#snippet items(group: ContextGroup)}
  {#each group.actions as action (action.label)}
    <Menu.Item
      aria-label={action.ariaLabel}
      disabled={action.disabled ?? false}
      variant={action.destructive ? "destructive" : "default"}
      onSelect={() => run(action)}
    >
      {#if action.icon}<Icon name={action.icon} size={16} />{/if}
      {action.label}
      {#if action.shortcut}<Menu.Shortcut aria-hidden="true">{action.shortcut}</Menu.Shortcut>{/if}
    </Menu.Item>
  {/each}
{/snippet}

<!-- A group's rows: brand's grid, a radio group, or plain rows; inside a submenu its heading is the submenu's row. -->
{#snippet body(group: ContextGroup, index: number, inSub: boolean)}
  {#if group.columns !== undefined}
    <Menu.Group>
      {#if !inSub && group.heading}<Menu.GroupHeading id={headingId(index)}>{group.heading}</Menu.GroupHeading>{/if}
      {@render radios(group, index, inSub)}
    </Menu.Group>
  {:else if group.actions.some((action) => action.checked !== undefined)}
    {@render radios(group, index, inSub)}
  {:else if group.actions.some((action) => action.on !== undefined)}
    <Menu.Group aria-label={inSub ? group.heading : undefined}>
      {#if !inSub && group.heading}<Menu.GroupHeading>{group.heading}</Menu.GroupHeading>{/if}
      {@render checkboxes(group)}
    </Menu.Group>
  {:else if inSub}
    {@render items(group)}
  {:else}
    <Menu.Group>
      {#if group.heading}<Menu.GroupHeading>{group.heading}</Menu.GroupHeading>{/if}
      {@render items(group)}
    </Menu.Group>
  {/if}
{/snippet}

{#each groups as group, index (index)}
  <!-- Submenu rows that follow one another sit together, without a separator between them. -->
  {#if index > 0 && !(group.submenu && groups[index - 1]?.submenu)}<Menu.Separator />{/if}
  {#if group.submenu && group.heading}
    <Menu.Sub>
      <Menu.SubTrigger>{group.heading}</Menu.SubTrigger>
      <Menu.SubContent side={narrow.current ? "bottom" : "right"} collisionPadding={8}
        >{@render body(group, index, true)}</Menu.SubContent
      >
    </Menu.Sub>
  {:else}
    {@render body(group, index, false)}
  {/if}
{/each}
