<!--
  A skills card: brand's chips (data-chips), as many as the card's size has room for (bodies.ts skillsShown), and the rest folded
  into "+N", a button that shows them all (and "Show fewer" folds them again) in a region that scrolls inside its cell.

  In the editor (`editor`) every skill shows, none folded, in a region that scrolls inside its cell (brand's
  data-board-scroll), so each can be reached. A skill is a chip that is a button (brand's data-chip and
  data-editable-item) and opens its form (skill-form.svelte) from a click, Enter or Space, or its right-click menu, which
  also moves or removes it. Its skills join the tab order only while the card is selected, after the card's cell, so
  Tab crosses an unselected card in one stop. An add row (brand's data-role="add-item") follows the chips while the card
  has room (a tab stop only while it is selected). Why the last save refused the card shows under it while no form is open.
  In the editor a card with no skills says so in the gallery's Empty, which brand styles; readers hide it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { itemField, movedItem, SKILLS_LIMITS, type SkillsContent, withItem } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "#lib/page-editor/card-actions.ts";
  import { skillsShown } from "./bodies.ts";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import SkillForm from "./skill-form.svelte";

  let {
    card,
    label,
    size,
    editor,
  }: { card: CardOf<"skills">; label: string; size: CardSize; editor?: ItemEditor<SkillsContent> } = $props();

  const shown = $derived(skillsShown(card.items.length, size));
  const folded = $derived(card.items.slice(shown));
  let expanded = $state(false);
  /** The skill the last save refused. */
  const refused = $derived(itemField(editor?.problem?.field));
  /** The skill an add just made, which takes focus once the add form closes. */
  let added: string | null = null;

  function apply(edit: ItemEditor<SkillsContent>, at: number, skill: string) {
    const adding = at >= edit.content.items.length;
    edit.onchange(
      { ...edit.content, items: withItem(edit.content.items, at, skill) },
      { message: adding ? "Skill added" : "Skill changed" },
    );
    if (adding) {
      // The add form's close hands focus to the new item (takeAdded). An add that fills the card also takes the add
      // row away, form and all, so focus is put there once the page shows it too.
      added = itemId(edit, at);
      void tick().then(() => document.getElementById(itemId(edit, at))?.focus());
    }
    edit.onopen(null);
  }

  function remove(edit: ItemEditor<SkillsContent>, index: number) {
    const next = edit.content.items.toSpliced(index, 1);
    const focus = next.length === 0 ? edit.cell : itemId(edit, Math.min(index, next.length - 1));
    edit.onchange({ ...edit.content, items: next }, { message: "Skill removed", undo: itemId(edit, index), focus });
  }

  function rowsOf(edit: ItemEditor<SkillsContent>, index: number) {
    const list = edit.content.items;
    return {
      groups: itemGroups({
        name: "skill",
        index,
        count: list.length,
        onedit: () => edit.onopen(index),
        onmove: (to: number) => {
          const next = movedItem(list, index, to);
          if (next === null) return;
          edit.onchange(
            { ...edit.content, items: next },
            { message: `Skill moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
          );
        },
        onremove: () => remove(edit, index),
      }),
      closeFocus: edit.closeFocus,
      links: false,
    };
  }

  function takeAdded(): string | null {
    const next = added;
    added = null;
    return next;
  }
</script>

{#if editor === undefined}
  <Card.Content data-board-scroll={expanded || undefined}>
    <ul data-chips aria-label={label}>
      {#each expanded ? card.items : card.items.slice(0, shown) as skill, index (index)}
        <li data-chip>{skill}</li>
      {/each}
      {#if folded.length > 0}
        <li>
          <button
            type="button"
            data-chip
            aria-expanded={expanded}
            title={expanded ? undefined : folded.join(", ")}
            onclick={() => (expanded = !expanded)}
          >
            {expanded ? "Show fewer" : `+${folded.length}`}
            {#if !expanded}<span class="sr-only">more: {folded.join(", ")}</span>{/if}
          </button>
        </li>
      {/if}
    </ul>
  </Card.Content>
{:else}
  {@const edit = editor}
  <Card.Content data-board-scroll>
    {#if card.items.length === 0}
      <Empty.Root>
        <Empty.Header><Empty.Description>No skills yet.</Empty.Description></Empty.Header>
      </Empty.Root>
    {/if}
    <ul data-chips aria-label={label}>
      {#each card.items as skill, index (index)}
        <li>
          <ItemPopover
            id={itemId(edit, index)}
            open={edit.open === index}
            onopen={(open) => edit.onopen(open ? index : null)}
            label="Edit skill"
            padding={edit.padding}
            closeFocus={edit.closeFocus}
          >
            {#snippet trigger(props)}
              <button
                type="button"
                {...props}
                tabindex={edit.active ? 0 : -1}
                data-chip
                data-editable-item
                data-item
                aria-label="Edit skill: {skill}"
                {@attach contextActions(() => rowsOf(edit, index))}
              >
                {skill}
              </button>
            {/snippet}
            <SkillForm
              {skill}
              refused={refused?.index === index ? edit.problem?.reason : undefined}
              onapply={(next) => apply(edit, index, next)}
              onremove={() => {
                edit.onopen(null);
                remove(edit, index);
              }}
            />
          </ItemPopover>
        </li>
      {/each}
    </ul>
    {#if card.items.length < SKILLS_LIMITS.items}
      <ItemPopover
        id={itemId(edit, "add")}
        open={edit.open === "add"}
        onopen={(open) => edit.onopen(open ? "add" : null)}
        label="Add a skill"
        padding={edit.padding}
        closeFocus={() => takeAdded() ?? edit.formFocus()}
      >
        {#snippet trigger(props)}
          <button {...props} type="button" tabindex={edit.active ? 0 : -1} data-role="add-item"
            ><Icon name="add" size={16} />Add skill</button
          >
        {/snippet}
        <SkillForm onapply={(next) => apply(edit, edit.content.items.length, next)} />
      </ItemPopover>
    {/if}
    {#if edit.problem !== undefined && edit.open === null}
      <Field.Error>{edit.problem.reason}</Field.Error>
    {/if}
  </Card.Content>
{/if}
