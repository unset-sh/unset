<!--
  A links card, by its `show` (bodies.ts linksShow): icons with labels, or icons only. Only an http(s) address is a link
  (httpHref), opening in a new tab outside the router (NEW_TAB_NOTE). The list scrolls inside its cell, so the region takes
  focus. In the editor (`editor`) a link is a button that opens link-form.svelte; its items join the tab order only while
  the card is selected, and an add row follows the list.
-->
<script lang="ts">
  import { tick } from "svelte";
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf, LinkItem } from "#lib/card-board/cards.ts";
  import { itemField, LINKS_LIMITS, type LinksContent, movedItem, withItem } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { httpHref } from "#lib/components/markdown-body/display-markdown.ts";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "../card-actions.ts";
  import { linkIcon, linkLabel, linksShow, NEW_TAB_NOTE } from "./bodies.ts";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import LinkForm from "./link-form.svelte";

  let {
    card,
    label,
    size,
    editor,
  }: { card: CardOf<"links">; label: string; size: CardSize; editor?: ItemEditor<LinksContent> } = $props();

  const titleId = $props.id();
  const show = $derived(linksShow(card, size));
  const items = $derived(
    card.items.flatMap((item) => {
      const href = httpHref(item.uri);
      return href === undefined ? [] : [{ item, href }];
    }),
  );
  /** The item the last save refused, and the field in it. */
  const refused = $derived(itemField(editor?.problem?.field));
  /** The link an add just made, which takes focus once the add form closes. */
  let added: string | null = null;

  function apply(edit: ItemEditor<LinksContent>, at: number, item: LinkItem) {
    const adding = at >= edit.content.items.length;
    edit.onchange(
      { ...edit.content, items: withItem(edit.content.items, at, item) },
      { message: adding ? "Link added" : "Link changed" },
    );
    if (adding) {
      // The add form's close hands focus to the new item (takeAdded). An add that fills the card also takes the add
      // row away, form and all, so focus is put there once the page shows it too.
      added = itemId(edit, at);
      void tick().then(() => document.getElementById(itemId(edit, at))?.focus());
    }
    edit.onopen(null);
  }

  function rowsOf(edit: ItemEditor<LinksContent>, index: number) {
    const list = edit.content.items;
    return {
      groups: itemGroups({
        name: "link",
        index,
        count: list.length,
        onedit: () => edit.onopen(index),
        onmove: (to: number) => {
          const next = movedItem(list, index, to);
          if (next === null) return;
          edit.onchange(
            { ...edit.content, items: next },
            { message: `Link moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
          );
        },
        onremove: () => {
          const next = list.toSpliced(index, 1);
          const focus = next.length === 0 ? edit.cell : itemId(edit, Math.min(index, next.length - 1));
          edit.onchange(
            { ...edit.content, items: next },
            { message: "Link removed", undo: itemId(edit, index), focus },
          );
        },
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

{#if card.title !== undefined}
  <Card.Header>
    <Card.Title id={titleId} dir="auto">{card.title}</Card.Title>
  </Card.Header>
{/if}
{#if editor === undefined}
  <Card.Content data-board-scroll tabindex={0} role="region" aria-label={label}>
    <ul
      data-link-list={show === "list" || undefined}
      data-link-icons={show === "icons" || undefined}
      aria-labelledby={card.title === undefined ? undefined : titleId}
    >
      {#each items as { item, href } (item)}
        <li>
          <a
            {href}
            rel="external noopener noreferrer nofollow ugc"
            target="_blank"
            aria-describedby={NEW_TAB_NOTE}
            aria-label={show === "icons" ? linkLabel(item) : undefined}
            title={show === "icons" ? linkLabel(item) : item.description}
          >
            <Icon name={linkIcon(item)} />
            {#if show === "list"}
              <span>{linkLabel(item)}</span>
              <Icon name="tabler:arrow-up-right" size={16} data-arrow aria-hidden="true" />
            {/if}
          </a>
        </li>
      {/each}
    </ul>
  </Card.Content>
{:else}
  {@const edit = editor}
  <Card.Content data-board-scroll>
    {#if card.items.length === 0}
      <Empty.Root>
        <Empty.Header><Empty.Description>No links yet.</Empty.Description></Empty.Header>
      </Empty.Root>
    {/if}
    <ul
      data-link-list={show === "list" || undefined}
      data-link-icons={show === "icons" || undefined}
      aria-label={card.title === undefined ? label : undefined}
      aria-labelledby={card.title === undefined ? undefined : titleId}
    >
      {#each card.items as item, index (item)}
        <li>
          <ItemPopover
            id={itemId(edit, index)}
            open={edit.open === index}
            onopen={(open) => edit.onopen(open ? index : null)}
            label="Edit link"
            padding={edit.padding}
          >
            {#snippet trigger(props)}
              <button
                type="button"
                {...props}
                tabindex={edit.active ? 0 : -1}
                data-editable-item
                data-item
                aria-label="Edit link: {linkLabel(item)}"
                title={show === "icons" ? linkLabel(item) : undefined}
                {@attach contextActions(() => rowsOf(edit, index))}
              >
                <Icon name={linkIcon(item)} />
                {#if show === "list"}
                  <span>{linkLabel(item)}</span>
                  <Icon name="tabler:arrow-up-right" size={16} data-arrow aria-hidden="true" />
                {/if}
              </button>
            {/snippet}
            <LinkForm
              {item}
              refused={refused?.index === index && edit.problem !== undefined
                ? { key: refused.key, reason: edit.problem.reason }
                : undefined}
              onapply={(next) => apply(edit, index, next)}
            />
          </ItemPopover>
        </li>
      {/each}
    </ul>
    {#if edit.active && card.items.length < LINKS_LIMITS.items}
      <ItemPopover
        id={itemId(edit, "add")}
        open={edit.open === "add"}
        onopen={(open) => edit.onopen(open ? "add" : null)}
        label="Add a link"
        padding={edit.padding}
        closeFocus={() => takeAdded() ?? edit.formFocus()}
      >
        {#snippet trigger(props)}
          <button {...props} type="button" data-role="add-item"><Icon name="add" size={16} />Add link</button>
        {/snippet}
        <LinkForm onapply={(next) => apply(edit, edit.content.items.length, next)} />
      </ItemPopover>
    {/if}
    {#if edit.problem !== undefined && edit.open === null}
      <Field.Error>{edit.problem.reason}</Field.Error>
    {/if}
  </Card.Content>
{/if}
