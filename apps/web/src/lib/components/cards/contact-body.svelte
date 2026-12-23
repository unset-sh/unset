<!--
  A contact card: its heading, its words and its buttons, the first one filled. A card one cell wide shows its first
  button alone. A link is http(s) (the API drops any other, and the page checks again) and opens
  in a new tab, which it says (NEW_TAB_NOTE); an email address becomes a mailto link only when it is one address and
  nothing else (bodies.ts mailtoHref), else its words. The card is a group named by its label, laid out by brand's
  contact recipe (data-contact, its buttons in data-contact-actions).

  In the editor (`editor`) a button goes nowhere: it opens its form (button-form.svelte) from a click, Enter or Space,
  or its right-click menu, which also moves or removes it. Every button shows, whatever the card's width, so each can
  be edited. Its buttons join the tab order only while the card is selected, after the card's cell. An add row
  (brand's data-role="add-item") follows them while the card has room (a tab stop only while it is selected). Why the last save refused the
  card shows under it while no form is open.
  In the editor a card with no buttons says so in the gallery's Empty, which brand styles; readers hide it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf, ContactButton } from "#lib/card-board/cards.ts";
  import { CONTACT_LIMITS, type ContactContent, itemField, movedItem, withItem } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { httpHref } from "#lib/components/markdown-body/display-markdown.ts";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "#lib/page-editor/card-actions.ts";
  import { contactButton, mailtoHref, NEW_TAB_NOTE } from "./bodies.ts";
  import ButtonForm from "./button-form.svelte";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";

  let {
    card,
    label,
    size,
    editor,
  }: { card: CardOf<"contact">; label: string; size: CardSize; editor?: ItemEditor<ContactContent> } = $props();

  const buttons = $derived(size.w === 1 && editor === undefined ? card.buttons.slice(0, 1) : card.buttons);
  /** The button the last save refused, and the field in it. */
  const refused = $derived(itemField(editor?.problem?.field));
  /** The button an add just made, which takes focus once the add form closes. */
  let added: string | null = null;

  function apply(edit: ItemEditor<ContactContent>, at: number, button: ContactButton) {
    const adding = at >= edit.content.buttons.length;
    edit.onchange(
      { ...edit.content, buttons: withItem(edit.content.buttons, at, button) },
      { message: adding ? "Button added" : "Button changed" },
    );
    if (adding) {
      // The add form's close hands focus to the new item (takeAdded). An add that fills the card also takes the add
      // row away, form and all, so focus is put there once the page shows it too.
      added = itemId(edit, at);
      void tick().then(() => document.getElementById(itemId(edit, at))?.focus());
    }
    edit.onopen(null);
  }

  function remove(edit: ItemEditor<ContactContent>, index: number) {
    const next = edit.content.buttons.toSpliced(index, 1);
    const focus = next.length === 0 ? edit.cell : itemId(edit, Math.min(index, next.length - 1));
    edit.onchange({ ...edit.content, buttons: next }, { message: "Button removed", undo: itemId(edit, index), focus });
  }

  function rowsOf(edit: ItemEditor<ContactContent>, index: number) {
    const list = edit.content.buttons;
    return {
      groups: itemGroups({
        name: "button",
        index,
        count: list.length,
        onedit: () => edit.onopen(index),
        onmove: (to: number) => {
          const next = movedItem(list, index, to);
          if (next === null) return;
          edit.onchange(
            { ...edit.content, buttons: next },
            { message: `Button moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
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

<div data-contact role="group" aria-label={label}>
  {#if card.heading !== undefined || card.text !== undefined}
    <Card.Header>
      {#if card.heading !== undefined}<Card.Title>{card.heading}</Card.Title>{/if}
      {#if card.text !== undefined}<Card.Description dir="auto">{card.text}</Card.Description>{/if}
    </Card.Header>
  {/if}
  {#if editor === undefined}
    {#if buttons.length > 0}
      <!-- A footer, so the buttons get the card's inline padding. -->
      <Card.Footer data-contact-actions>
        {#each buttons as button, index (button)}
          {@const { label: words, icon } = contactButton(button)}
          {@const href = button.type === "email" ? mailtoHref(button.address) : httpHref(button.uri)}
          {@const variant = index === 0 ? "default" : "outline"}
          {#if href === undefined}
            <span>{words}</span>
          {:else if button.type === "email"}
            <Button {href} {variant}><Icon name={icon} size={16} />{words}</Button>
          {:else}
            <Button
              {href}
              {variant}
              rel="external noopener noreferrer nofollow ugc"
              target="_blank"
              aria-describedby={NEW_TAB_NOTE}><Icon name={icon} size={16} />{words}</Button
            >
          {/if}
        {/each}
      </Card.Footer>
    {/if}
  {:else}
    {@const edit = editor}
    {#if buttons.length === 0}
      <Empty.Root>
        <Empty.Header><Empty.Description>No buttons yet.</Empty.Description></Empty.Header>
      </Empty.Root>
    {/if}
    <Card.Footer data-contact-actions>
      {#each buttons as button, index (button)}
        {@const { label: words, icon } = contactButton(button)}
        <ItemPopover
          id={itemId(edit, index)}
          open={edit.open === index}
          onopen={(open) => edit.onopen(open ? index : null)}
          label="Edit button"
          padding={edit.padding}
          closeFocus={edit.closeFocus}
        >
          {#snippet trigger(props)}
            <Button
              {...props}
              variant={index === 0 ? "default" : "outline"}
              tabindex={edit.active ? 0 : -1}
              data-editable-item
              data-item
              aria-label="Edit button: {words}"
              {@attach contextActions(() => rowsOf(edit, index))}><Icon name={icon} size={16} />{words}</Button
            >
          {/snippet}
          <ButtonForm
            {button}
            refused={refused?.index === index && edit.problem !== undefined
              ? { key: refused.key, reason: edit.problem.reason }
              : undefined}
            onapply={(next) => apply(edit, index, next)}
            onremove={() => {
              edit.onopen(null);
              remove(edit, index);
            }}
          />
        </ItemPopover>
      {/each}
      {#if buttons.length < CONTACT_LIMITS.buttons}
        <ItemPopover
          id={itemId(edit, "add")}
          open={edit.open === "add"}
          onopen={(open) => edit.onopen(open ? "add" : null)}
          label="Add a button"
          padding={edit.padding}
          closeFocus={() => takeAdded() ?? edit.formFocus()}
        >
          {#snippet trigger(props)}
            <button {...props} type="button" tabindex={edit.active ? 0 : -1} data-role="add-item"
              ><Icon name="add" size={16} />Add button</button
            >
          {/snippet}
          <ButtonForm onapply={(next) => apply(edit, edit.content.buttons.length, next)} />
        </ItemPopover>
      {/if}
    </Card.Footer>
    {#if edit.problem !== undefined && edit.open === null}
      <Card.Content><Field.Error>{edit.problem.reason}</Field.Error></Card.Content>
    {/if}
  {/if}
</div>
