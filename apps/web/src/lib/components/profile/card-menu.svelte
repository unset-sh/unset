<!--
  A card's actions, in two menus that hold the same rows: a right-click (or long-press) context menu on the whole card,
  and a dropdown on the card's visible "More" button, which keyboard and touch reach without a long-press. Bits UI
  owns both menus' keyboard, focus and ARIA (bits-ui 2.20.6 ContextMenu and DropdownMenu). The rows: moving the card
  on the page's grid, its surface as a radio group, and Delete. The page decides what each one does.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { isSurface, type Surface, SURFACES } from "#lib/card-surface.ts";
  import { Icon, type IconName } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as ContextMenu from "#lib/components/ui/context-menu/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import type { Move } from "#lib/page-grid.ts";

  let {
    label,
    surface = $bindable(),
    canMove,
    onmove,
    ondelete,
    onclosefocus,
    moreId,
    children,
  }: {
    /** The card's name, as the More button announces it ("Card 2 actions"). */
    label: string;
    surface: Surface;
    /** Whether `move` changes the grid, read when a menu opens. */
    canMove: (move: Move) => boolean;
    onmove: (move: Move) => void;
    ondelete: () => void;
    /**
     * The id of the control focus goes to when a menu closes, or null for Bits UI's own choice (the menu's trigger). A
     * row that moves or removes the card names the control that holds focus next, once the page has redrawn.
     */
    onclosefocus: () => string | null;
    /** The More button's id. */
    moreId: string;
    children: Snippet;
  } = $props();

  const MOVES: readonly { move: Move; label: string; icon?: IconName }[] = [
    { move: "left", label: "Move left", icon: "tabler:arrow-left" },
    { move: "right", label: "Move right", icon: "tabler:arrow-right" },
    { move: "up", label: "Move up", icon: "tabler:arrow-up" },
    { move: "down", label: "Move down", icon: "tabler:arrow-down" },
    { move: "wider", label: "Wider" },
    { move: "narrower", label: "Narrower" },
  ];
  const NAMES: Record<Surface, string> = { filled: "Filled", outlined: "Outlined", plain: "Plain" };

  function closeFocus(event: Event) {
    const next = onclosefocus();
    if (next === null) return;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }
</script>

<ContextMenu.Root>
  <ContextMenu.Trigger>
    {#snippet child({ props })}
      <div {...props} class="relative flex min-w-0 flex-1 flex-col">
        {@render children()}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props: trigger })}
              <Button
                {...trigger}
                id={moreId}
                type="button"
                variant="ghost"
                size="icon-sm"
                class="absolute end-2 top-2"
                aria-label="{label} actions"
              >
                <Icon name="more" size={16} />
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content class="w-56" align="end" onCloseAutoFocus={closeFocus}>
            <DropdownMenu.Group>
              {#each MOVES as { move, label: name, icon } (move)}
                <DropdownMenu.Item disabled={!canMove(move)} onSelect={() => onmove(move)}>
                  {#if icon}<Icon name={icon} size={16} />{/if}
                  {name}
                </DropdownMenu.Item>
              {/each}
            </DropdownMenu.Group>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup bind:value={() => surface, (value) => isSurface(value) && (surface = value)}>
              <DropdownMenu.GroupHeading>Style</DropdownMenu.GroupHeading>
              {#each SURFACES as value (value)}
                <DropdownMenu.RadioItem {value}>{NAMES[value]}</DropdownMenu.RadioItem>
              {/each}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator />
            <DropdownMenu.Group>
              <DropdownMenu.Item variant="destructive" onSelect={ondelete}>
                <Icon name="delete" size={16} />
                Delete
              </DropdownMenu.Item>
            </DropdownMenu.Group>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    {/snippet}
  </ContextMenu.Trigger>
  <ContextMenu.Content class="w-56" onCloseAutoFocus={closeFocus}>
    <ContextMenu.Group>
      {#each MOVES as { move, label: name, icon } (move)}
        <ContextMenu.Item disabled={!canMove(move)} onSelect={() => onmove(move)}>
          {#if icon}<Icon name={icon} size={16} />{/if}
          {name}
        </ContextMenu.Item>
      {/each}
    </ContextMenu.Group>
    <ContextMenu.Separator />
    <ContextMenu.RadioGroup bind:value={() => surface, (value) => isSurface(value) && (surface = value)}>
      <ContextMenu.GroupHeading>Style</ContextMenu.GroupHeading>
      {#each SURFACES as value (value)}
        <ContextMenu.RadioItem {value}>{NAMES[value]}</ContextMenu.RadioItem>
      {/each}
    </ContextMenu.RadioGroup>
    <ContextMenu.Separator />
    <ContextMenu.Group>
      <ContextMenu.Item variant="destructive" onSelect={ondelete}>
        <Icon name="delete" size={16} />
        Delete
      </ContextMenu.Item>
    </ContextMenu.Group>
  </ContextMenu.Content>
</ContextMenu.Root>
