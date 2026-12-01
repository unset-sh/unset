<!--
  A pictures card, by its `show` (bodies.ts picturesShow): the first picture alone, one at a time with arrows and a
  count, or a mosaic of two and "+N". The card runs to its edge (brand's data-bleed). No picture can be drawn yet, so
  each is its placeholder (picture-placeholder.svelte). Brand's pictures recipe (data-pictures, data-layout) lays
  the tiles out and floats the carousel's count and arrows over its picture.

  In the editor (`editor`) every picture shows, in brand's editing layout (data-layout="edit": square tiles that scroll
  down inside the card). Each is a button (brand's button[data-picture]) that opens its form (picture-form.svelte) for
  its description from a click, Enter or Space, or its right-click menu, which also moves or removes it. A picture
  without a description carries brand's data-role="missing-alt" tag. Its pictures join the tab order only while the
  card is selected, after the card's cell, so Tab crosses an unselected card in one stop. Why the last save refused
  the card shows under it while no form is open.

  Adding a picture waits for uploads (POST /me/images): its tile goes last in the editing layout, as brand's
  data-role="add-item" button, and the page's menu gains its add row (ItemsActions `add`) then. Until it exists there
  is no add tile, rather than one that does nothing, and a card with no pictures says so in the gallery's Empty, which
  brand styles.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { itemField, movedItem, type PicturesContent, withAlt } from "#lib/card-board/content.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Empty from "#lib/components/ui/empty/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "../card-actions.ts";
  import { picturesShow } from "./bodies.ts";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import PictureForm from "./picture-form.svelte";
  import PicturePlaceholder from "./picture-placeholder.svelte";

  let {
    card,
    label,
    size,
    editor,
  }: { card: CardOf<"pictures">; label: string; size: CardSize; editor?: ItemEditor<PicturesContent> } = $props();

  const show = $derived(picturesShow(card, size));
  const count = $derived(card.images.length);
  let chosen = $state(0);
  /** The picture the carousel shows; a card that lost pictures since shows its last. */
  const at = $derived(Math.min(chosen, count - 1));
  const turn = (by: 1 | -1) => (chosen = (at + by + count) % count);
  /** The picture the last save refused (a description, or a picture listed twice), and the part of it named. */
  const refused = $derived(itemField(editor?.problem?.field));

  /** A picture's tile's name: its place and its description. */
  const tileName = (alt: string, index: number) =>
    `Edit picture ${index + 1} of ${count}: ${alt.trim() === "" ? "no description" : alt}`;

  function describe(edit: ItemEditor<PicturesContent>, at: number, alt: string) {
    const use = edit.content.images[at];
    if (use === undefined) return;
    edit.onchange(
      { ...edit.content, images: edit.content.images.with(at, withAlt(use, alt)) },
      {
        message: "Picture description changed",
      },
    );
    edit.onopen(null);
  }

  function rowsOf(edit: ItemEditor<PicturesContent>, index: number) {
    const list = edit.content.images;
    return {
      groups: itemGroups({
        name: "picture",
        index,
        count: list.length,
        onedit: () => edit.onopen(index),
        onmove: (to: number) => {
          const next = movedItem(list, index, to);
          if (next === null) return;
          edit.onchange(
            { ...edit.content, images: next },
            { message: `Picture moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
          );
        },
        onremove: () => {
          const next = list.toSpliced(index, 1);
          const focus = next.length === 0 ? edit.cell : itemId(edit, Math.min(index, next.length - 1));
          edit.onchange(
            { ...edit.content, images: next },
            { message: "Picture removed", undo: itemId(edit, index), focus },
          );
        },
      }),
      closeFocus: edit.closeFocus,
      links: false,
    };
  }
</script>

{#if editor !== undefined}
  {@const edit = editor}
  {#if card.images.length === 0}
    <Empty.Root>
      <Empty.Header><Empty.Description>Pictures can be added once upload is ready.</Empty.Description></Empty.Header>
    </Empty.Root>
  {:else}
    <div data-pictures data-layout="edit" role="group" aria-label={label}>
      {#each card.images as image, index (index)}
        <ItemPopover
          id={itemId(edit, index)}
          open={edit.open === index}
          onopen={(open) => edit.onopen(open ? index : null)}
          label="Edit picture description"
          padding={edit.padding}
        >
          {#snippet trigger(props)}
            <button
              type="button"
              {...props}
              tabindex={edit.active ? 0 : -1}
              data-picture
              data-editable-item
              data-item
              aria-label={tileName(image.alt, index)}
              {@attach contextActions(() => rowsOf(edit, index))}
            >
              <Icon name="tabler:photo" />
              {#if image.alt.trim() === ""}<span data-role="missing-alt" aria-hidden="true">No description</span>{/if}
            </button>
          {/snippet}
          <PictureForm
            alt={image.alt}
            refused={refused?.index === index && edit.problem !== undefined
              ? { key: refused.key, reason: edit.problem.reason }
              : undefined}
            onapply={(alt) => describe(edit, index, alt)}
          />
        </ItemPopover>
      {/each}
    </div>
  {/if}
  {#if edit.problem !== undefined && edit.open === null}
    <Field.Error>{edit.problem.reason}</Field.Error>
  {/if}
{:else}
  <div
    data-pictures
    data-layout={show === "mosaic" ? "mosaic" : show === "carousel" ? "carousel" : "one"}
    role="group"
    aria-roledescription={show === "carousel" ? "carousel" : undefined}
    aria-label={label}
  >
    {#if show === "mosaic"}
      {#each card.images.slice(0, 2) as image, index (index)}
        <PicturePlaceholder alt={image.alt} />
      {/each}
      {#if count > 2}
        <p data-picture data-more>
          <span aria-hidden="true">+{count - 2}</span><span class="sr-only">and {count - 2} more pictures</span>
        </p>
      {/if}
    {:else if show === "carousel"}
      {@const image = card.images[at]}
      {#if image !== undefined}<PicturePlaceholder alt={image.alt} />{/if}
      <div data-carousel-controls>
        <span data-carousel-count aria-live="polite">{at + 1} / {count}</span>
        <span data-carousel-arrows>
          <Button type="button" variant="outline" size="icon-sm" aria-label="Previous picture" onclick={() => turn(-1)}>
            <Icon name="tabler:chevron-left" size={16} />
          </Button>
          <Button type="button" variant="outline" size="icon-sm" aria-label="Next picture" onclick={() => turn(1)}>
            <Icon name="tabler:chevron-right" size={16} />
          </Button>
        </span>
      </div>
    {:else if card.images[0] !== undefined}
      <PicturePlaceholder alt={card.images[0].alt} />
    {/if}
  </div>
{/if}
