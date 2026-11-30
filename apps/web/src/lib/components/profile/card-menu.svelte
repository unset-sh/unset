<!--
  A card's actions, in two menus that hold the same rows: a right-click (or long-press) context menu on the card's
  frame, and a dropdown on the card's visible "More" button, which keyboard and touch reach without a long-press. Bits
  UI owns both menus' keyboard, focus and ARIA (bits-ui 2.20.6 ContextMenu and DropdownMenu). The rows: moving the card
  on the page's grid, its surface as a radio group, and Delete. The page decides what each one does.

  Inside the words the browser's own menu stays: Bits' trigger always prevents the default menu and starts a 700 ms
  long-press (dist/bits/menu/menu.svelte.js, ContextMenuTriggerState `oncontextmenu`, `onpointerdown`), which would
  take spellcheck, paste and touch selection from the editor, so those two handlers skip an event from editable text.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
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
    onsurface,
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
    /** After the surface changes, with its name. */
    onsurface: (name: string) => void;
    /**
     * The id of the control focus goes to when a menu closes, or null for Bits UI's own choice (the menu's trigger). A
     * row that moves or removes the card names the control that holds focus next, once the page has redrawn.
     */
    onclosefocus: () => string | null;
    /** The More button's id. */
    moreId: string;
    children: Snippet;
  } = $props();

  // The grid has one column below Tailwind's lg breakpoint (card-grid.svelte), where only up and down change anything.
  const wide = new MediaQuery("min-width: 64rem");
  const MOVES: readonly { move: Move; label: string; icon: IconName; across?: true }[] = [
    { move: "left", label: "Move left", icon: "tabler:arrow-left", across: true },
    { move: "right", label: "Move right", icon: "tabler:arrow-right", across: true },
    { move: "up", label: "Move up", icon: "tabler:arrow-up" },
    { move: "down", label: "Move down", icon: "tabler:arrow-down" },
    { move: "wider", label: "Wider", icon: "tabler:maximize", across: true },
    { move: "narrower", label: "Narrower", icon: "tabler:minimize", across: true },
  ];
  const NAMES: Record<Surface, string> = { filled: "Filled", outlined: "Outlined", plain: "Plain" };

  const chosen = {
    get value(): string {
      return surface;
    },
    set value(next: string) {
      if (!isSurface(next) || next === surface) return;
      surface = next;
      onsurface(NAMES[next]);
    },
  };

  function closeFocus(event: Event) {
    const next = onclosefocus();
    if (next === null) return;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }

  const inWords = (event: Event) => event.target instanceof Element && event.target.closest('[contenteditable="true"]');

  /**
   * Bits' trigger props, with the two handlers that take the browser's menu left out for editable text, and without
   * the trigger's one style attribute, `pointer-events: auto;` (context-menu-trigger.svelte), which the page's CSP
   * refuses (vite.config.ts, `style-src-attr`). The wrapper's `pointer-events-auto` class gives the same rule.
   */
  function framed(props: Record<string, unknown>): Record<string, unknown> {
    const skip =
      (handler: unknown) =>
      (event: Event): void => {
        if (!inWords(event) && typeof handler === "function") handler(event);
      };
    const { style: _style, ...rest } = props;
    return { ...rest, oncontextmenu: skip(props.oncontextmenu), onpointerdown: skip(props.onpointerdown) };
  }
</script>

{#snippet rows(Menu: typeof ContextMenu | typeof DropdownMenu)}
  <Menu.Group>
    {#each MOVES as { move, label: name, icon, across } (move)}
      <!-- A move that can never work at this width is left out; one that cannot work from here stays, disabled. -->
      {#if !across || wide.current}
        <Menu.Item disabled={!canMove(move)} onSelect={() => onmove(move)}>
          <Icon name={icon} size={16} />
          {name}
        </Menu.Item>
      {/if}
    {/each}
  </Menu.Group>
  <Menu.Separator />
  <Menu.RadioGroup bind:value={chosen.value}>
    <Menu.GroupHeading>Style</Menu.GroupHeading>
    {#each SURFACES as value (value)}
      <Menu.RadioItem {value}>{NAMES[value]}</Menu.RadioItem>
    {/each}
  </Menu.RadioGroup>
  <Menu.Separator />
  <Menu.Group>
    <Menu.Item variant="destructive" onSelect={ondelete}>
      <Icon name="delete" size={16} />
      Delete
    </Menu.Item>
  </Menu.Group>
{/snippet}

<ContextMenu.Root>
  <ContextMenu.Trigger>
    {#snippet child({ props })}
      <!-- The More button sits over the card's top end corner, so the card's content keeps clear of it. -->
      <div
        {...framed(props)}
        class="pointer-events-auto relative flex min-w-0 flex-1 flex-col [&_[data-slot=card-content]]:pe-12"
      >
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
          <DropdownMenu.Content class="w-56" align="end" collisionPadding={8} onCloseAutoFocus={closeFocus}>
            {@render rows(DropdownMenu)}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    {/snippet}
  </ContextMenu.Trigger>
  <ContextMenu.Content class="w-56" collisionPadding={8} onCloseAutoFocus={closeFocus}>
    {@render rows(ContextMenu)}
  </ContextMenu.Content>
</ContextMenu.Root>
