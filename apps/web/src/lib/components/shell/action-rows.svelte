<!--
  The rows of a context menu or a dropdown menu from groups of actions (#lib/shell/context-menu.ts), one group after
  another with a separator between. A group whose actions carry `checked` is a radio group. Rows are Bits UI's, so
  its keyboard, focus and ARIA come with them (bits-ui 2.20.6 ContextMenu and DropdownMenu).
-->
<script lang="ts">
  import { Icon } from "#lib/components/icon/index.js";
  import * as ContextMenu from "#lib/components/ui/context-menu/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import type { ContextAction, ContextGroup } from "#lib/shell/context-menu.ts";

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
</script>

{#each groups as group, index (index)}
  {#if index > 0}<Menu.Separator />{/if}
  {#if group.actions.some((action) => action.checked !== undefined)}
    <Menu.RadioGroup value={group.actions.find((action) => action.checked)?.label ?? ""}>
      {#if group.heading}<Menu.GroupHeading>{group.heading}</Menu.GroupHeading>{/if}
      {#each group.actions as action (action.label)}
        <Menu.RadioItem
          value={action.label}
          disabled={action.disabled ?? false}
          closeOnSelect
          onSelect={() => run(action)}
        >
          {action.label}
        </Menu.RadioItem>
      {/each}
    </Menu.RadioGroup>
  {:else}
    <Menu.Group>
      {#if group.heading}<Menu.GroupHeading>{group.heading}</Menu.GroupHeading>{/if}
      {#each group.actions as action (action.label)}
        <Menu.Item
          disabled={action.disabled ?? false}
          variant={action.destructive ? "destructive" : "default"}
          onSelect={() => run(action)}
        >
          {#if action.icon}<Icon name={action.icon} size={16} />{/if}
          {action.label}
        </Menu.Item>
      {/each}
    </Menu.Group>
  {/if}
{/each}
