<!--
  A projects card: its title, then its projects side by side, each with its tag and, unless `show` is titles, its
  description. A project with an http(s) address is a link that opens in a new tab, outside SvelteKit's router
  (rel="external") and says so (NEW_TAB_NOTE). Brand's projects recipe scrolls the list sideways itself, so the list
  takes focus and the keyboard scrolls it too. A project whose picture is a library image shows it first, above its
  title, as brand's picture tile (picture-placeholder.svelte, drawn from library-image.ts drawingOf); a project with no
  picture, or a draft one, has no tile, as brand's recipe expects.

  In the editor (`editor`) a project goes nowhere: its title is a button (brand's data-editable-item, inside the
  recipe's <strong>, since a button holds no paragraph) that opens its form (project-form.svelte) from a click, Enter
  or Space, or its right-click menu, which also moves or removes it. Its picture shows as it does to readers. Its projects join the
  tab order only while the card is selected, after the card's cell, so Tab crosses an unselected card in one stop, and
  the list scrolls to the one that takes focus. An add row (brand's data-role="add-item") ends the list while the card
  has room (a tab stop only while it is selected). Why the last save refused the card shows under it while no form is open.
  In the editor a card with no projects says so in the gallery's Empty, which brand styles; readers hide it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import {
    itemField,
    movedItem,
    PROJECTS_LIMITS,
    type ProjectsContent,
    type ProjectWrite,
    withItem,
  } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { httpHref } from "#lib/components/markdown-body/display-markdown.ts";
  import { drawingOf } from "#lib/image-library/library-image.ts";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "#lib/page-editor/card-actions.ts";
  import { NEW_TAB_NOTE } from "./bodies.ts";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import PicturePlaceholder from "./picture-placeholder.svelte";
  import ProjectForm from "./project-form.svelte";

  let {
    card,
    label,
    owner,
    editor,
  }: {
    /** The card as read, or in the editor as it stands, a project's picture possibly a draft. */
    card: Omit<CardOf<"projects">, "items"> & ProjectsContent;
    label: string;
    /** The DID of the profile the card is on: only its own library images are drawn (library-image.ts). */
    owner: string;
    editor?: ItemEditor<ProjectsContent>;
  } = $props();

  const titleId = $props.id();
  /** The project the last save refused, and the field in it. */
  const refused = $derived(itemField(editor?.problem?.field));
  /** The project an add just made, which takes focus once the add form closes. */
  let added: string | null = null;

  function apply(edit: ItemEditor<ProjectsContent>, at: number, item: ProjectWrite) {
    const adding = at >= edit.content.items.length;
    edit.onchange(
      { ...edit.content, items: withItem(edit.content.items, at, item) },
      { message: adding ? "Project added" : "Project changed" },
    );
    if (adding) {
      // The add form's close hands focus to the new item (takeAdded). An add that fills the card also takes the add
      // row away, form and all, so focus is put there once the page shows it too.
      added = itemId(edit, at);
      void tick().then(() => document.getElementById(itemId(edit, at))?.focus());
    }
    edit.onopen(null);
  }

  function remove(edit: ItemEditor<ProjectsContent>, index: number) {
    const next = edit.content.items.toSpliced(index, 1);
    const focus = next.length === 0 ? edit.cell : itemId(edit, Math.min(index, next.length - 1));
    edit.onchange({ ...edit.content, items: next }, { message: "Project removed", undo: itemId(edit, index), focus });
  }

  function rowsOf(edit: ItemEditor<ProjectsContent>, index: number) {
    const list = edit.content.items;
    return {
      groups: itemGroups({
        name: "project",
        index,
        count: list.length,
        onedit: () => edit.onopen(index),
        onmove: (to: number) => {
          const next = movedItem(list, index, to);
          if (next === null) return;
          edit.onchange(
            { ...edit.content, items: next },
            { message: `Project moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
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

<!-- A project's picture, first in its item, only when it has one to draw. -->
{#snippet picture(item: ProjectWrite)}
  {#if item.image !== undefined}
    {@const src = drawingOf(item.image, owner)}
    {#if src !== undefined}<PicturePlaceholder
        alt={item.image.alt}
        {src}
        crop={item.image.crop}
        labels={card.labels}
      />{/if}
  {/if}
{/snippet}

{#if card.title !== undefined}
  <Card.Header>
    <Card.Title id={titleId} dir="auto">{card.title}</Card.Title>
  </Card.Header>
{/if}
{#if editor === undefined}
  <Card.Content class="min-h-0 flex-1">
    <!-- The list is the element that scrolls (brand's recipe), and a scrolling element takes focus so the keyboard can
         scroll it (WCAG 2.1.1), like code-block-content's <pre>. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <ul
      data-projects
      tabindex={0}
      aria-labelledby={card.title === undefined ? undefined : titleId}
      aria-label={card.title === undefined ? label : undefined}
    >
      {#each card.items as item (item)}
        {@const href = item.uri === undefined ? undefined : httpHref(item.uri)}
        <li data-project>
          {@render picture(item)}
          {#if href === undefined}
            <strong>{item.title}</strong>
          {:else}
            <a {href} rel="external noopener noreferrer nofollow ugc" target="_blank" aria-describedby={NEW_TAB_NOTE}
              >{item.title}</a
            >
          {/if}
          {#if card.show !== "titles" && item.description !== undefined}
            <p dir="auto">{item.description}</p>
          {/if}
          {#if item.tag !== undefined}<span data-project-meta>{item.tag}</span>{/if}
        </li>
      {/each}
    </ul>
  </Card.Content>
{:else}
  {@const edit = editor}
  <Card.Content class="min-h-0 flex-1">
    {#if card.items.length === 0}
      <Empty.Root>
        <Empty.Header><Empty.Description>No projects yet.</Empty.Description></Empty.Header>
      </Empty.Root>
    {/if}
    <!-- Each project's button takes focus, and the list scrolls to it, so the list itself is no tab stop here. -->
    <ul
      data-projects
      aria-labelledby={card.title === undefined ? undefined : titleId}
      aria-label={card.title === undefined ? label : undefined}
    >
      {#each card.items as item, index (item)}
        <li data-project>
          {@render picture(item)}
          <strong>
            <ItemPopover
              id={itemId(edit, index)}
              open={edit.open === index}
              onopen={(open) => edit.onopen(open ? index : null)}
              label="Edit project"
              padding={edit.padding}
              closeFocus={edit.closeFocus}
            >
              {#snippet trigger(props)}
                <button
                  type="button"
                  {...props}
                  tabindex={edit.active ? 0 : -1}
                  data-editable-item
                  data-item
                  aria-label="Edit project: {item.title}"
                  {@attach contextActions(() => rowsOf(edit, index))}
                >
                  {item.title}
                </button>
              {/snippet}
              <ProjectForm
                {item}
                refused={refused?.index === index && edit.problem !== undefined
                  ? { key: refused.key, reason: edit.problem.reason }
                  : undefined}
                onapply={(next) => apply(edit, index, next)}
                onremove={() => {
                  edit.onopen(null);
                  remove(edit, index);
                }}
                labels={card.labels}
                {owner}
                upload={edit.upload}
                uploaded={edit.uploaded}
              />
            </ItemPopover>
          </strong>
          {#if card.show !== "titles" && item.description !== undefined}
            <p dir="auto">{item.description}</p>
          {/if}
          {#if item.tag !== undefined}<span data-project-meta>{item.tag}</span>{/if}
        </li>
      {/each}
      {#if card.items.length < PROJECTS_LIMITS.items}
        <li>
          <ItemPopover
            id={itemId(edit, "add")}
            open={edit.open === "add"}
            onopen={(open) => edit.onopen(open ? "add" : null)}
            label="Add a project"
            padding={edit.padding}
            closeFocus={() => takeAdded() ?? edit.formFocus()}
          >
            {#snippet trigger(props)}
              <button {...props} type="button" tabindex={edit.active ? 0 : -1} data-role="add-item"
                ><Icon name="add" size={16} />Add project</button
              >
            {/snippet}
            <ProjectForm
              onapply={(next) => apply(edit, edit.content.items.length, next)}
              {owner}
              upload={edit.upload}
              uploaded={edit.uploaded}
            />
          </ItemPopover>
        </li>
      {/if}
    </ul>
  </Card.Content>
  {#if edit.problem !== undefined && edit.open === null}
    <Field.Error>{edit.problem.reason}</Field.Error>
  {/if}
{/if}
