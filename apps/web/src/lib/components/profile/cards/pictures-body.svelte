<!--
  A pictures card, by its `show` (bodies.ts picturesShow): the first picture alone, one at a time with arrows and a
  count, or a mosaic of two and "+N". The card runs to its edge (brand's data-bleed). Each picture is its tile
  (picture-placeholder.svelte), drawn from web's image route once it is a library image (library-image.ts drawingOf). Brand's pictures recipe (data-pictures, data-layout) lays
  the tiles out and floats the carousel's count and arrows over its picture.

  In the editor (`editor`) the card draws the display readers see: the same layout, with each
  picture it shows a button (brand's button[data-picture]) that opens its form (picture-form.svelte) for its
  description from a click, Enter or Space, or its right-click menu, which also moves or removes it. Pictures the
  display leaves out stay in reach: a carousel, or one picture of several, keeps its count and arrows (brand's carousel
  controls) to turn to each, and a mosaic's "+N" tile is a button that turns its second tile to the next picture after
  the first. A picture that is added, moved or kept after a removal is turned to, so it shows and can take focus. A picture
  without a description carries brand's data-role="missing-alt" tag. A library image is drawn in its tile, after the
  icon; a drawing that fails is dropped (picture-drawing.ts), leaving the icon. Its pictures and controls join the tab
  order only while the card is selected, after the card's cell, so Tab crosses an unselected card in one stop. Why the
  last save refused the card shows under it while no form is open.

  The add tile is brand's data-role="add-item": in the carousel controls' row over the pictures (an outline button, on
  the page's ground as brand draws a button there), or after the gallery's Empty when the card has no pictures. It, and
  the card menu's "Add picture" row (the page opens the "add" form), choose a file, which goes at once to web's POST /me/images (ItemEditor `upload`); the tile says so while it goes (disabled and
  aria-busy, brand's busy add row). The menu row clicks this card's file field itself (item-editor.ts pictureFileId). An added picture
  is a draft (content.ts DraftImage) at the end of the card, whose description form opens next, and the next save
  publishes it. The page cannot draw it (its CSP allows no blob: image), so its tile shows its file's name and size in
  brand's data-caption. Why a file was not added shows under the card. A card taken away while its file goes drops
  the picture: nothing is written to a card that is no longer there.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import type { CardSize } from "@unset-sh/card-grid";
  import { SvelteSet } from "svelte/reactivity";
  import type { CardOf, Crop } from "#lib/card-board/cards.ts";
  import {
    draftUse,
    isDraftImage,
    itemField,
    movedItem,
    PICTURES_LIMITS,
    type PicturesContent,
    withAlt,
    withCrop,
  } from "#lib/card-board/content.ts";
  import { aspectFor } from "#lib/image-library/crop.ts";
  import { drawingOf } from "#lib/image-library/library-image.ts";
  import { fileSize, PICTURE_TYPES, type Uploaded } from "#lib/image-library/upload.ts";
  import LibraryPicker from "../../image-library/library-picker.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { itemGroups } from "../card-actions.ts";
  import { picturesShow } from "./bodies.ts";
  import { type ItemEditor, itemId, pictureFileId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import CroppedImage from "../../image-library/cropped-image.svelte";
  import PictureForm from "./picture-form.svelte";
  import PicturePlaceholder from "./picture-placeholder.svelte";
  import PictureProblem from "./picture-problem.svelte";

  let {
    card,
    label,
    size,
    owner,
    editor,
  }: {
    /** The card as read, or in the editor as it stands, its pictures possibly drafts. */
    card: Omit<CardOf<"pictures">, "images"> & PicturesContent;
    label: string;
    size: CardSize;
    /** The DID of the profile the card is on: only its own library images are drawn (library-image.ts). */
    owner: string;
    editor?: ItemEditor<PicturesContent>;
  } = $props();

  const show = $derived(picturesShow(card, size));
  const count = $derived(card.images.length);
  /** The first picture the arrows turn: a mosaic's first tile always shows the first picture, its second tile turns. */
  const first = $derived(show === "mosaic" ? 1 : 0);
  let chosen = $state(0);
  /** The picture the carousel (or a mosaic's second tile) shows; a card that lost pictures since shows its last. */
  const at = $derived(Math.max(first, Math.min(chosen, count - 1)));
  const turn = (by: 1 | -1) => {
    const span = count - first;
    chosen = first + ((at - first + by + span) % span);
  };
  /** Turns the display to the picture at `index`, so it shows: the one a change hands focus to. */
  const turnTo = (index: number) => (chosen = index);
  /** The picture the last save refused (a description, or a picture listed twice), and the part of it named. */
  const refused = $derived(itemField(editor?.problem?.field));

  /** The addresses whose drawing failed in the editor's tiles, which show their placeholder instead. */
  const broken = new SvelteSet<string>();

  /** A picture's tile's name: its place and its description. */
  const tileName = (alt: string, index: number) =>
    `Edit picture ${index + 1} of ${count}: ${alt.trim() === "" ? "no description" : alt}`;

  /** The file field the add tile and the menu's "Add picture" open. */
  let chooser = $state<HTMLInputElement | null>(null);
  /** The file being added, while it goes. */
  let sending = $state<string | null>(null);
  /** Why the last file was not added. */
  let failure = $state<Extract<Uploaded, { ok: false }> | null>(null);
  /** The add tile shows while the card is selected and has room, and while a file goes. */
  const adding = $derived(editor?.active === true && (count < PICTURES_LIMITS.images || sending !== null));
  /** The card left the page (deleted, or the editor closed) while a file went. */
  let gone = false;
  $effect(() => () => {
    gone = true;
  });

  /**
   * The file field's value, bound through the gallery's Input (which binds its own `value`): emptied once a file is
   * taken, so choosing the same file again (a retry) is a change too. Set on the element directly, the Input's binding
   * would write the old name back, which a file field refuses.
   */
  let picked = $state("");

  /** Takes the chosen file and empties the field. */
  function chose(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    picked = "";
    if (file !== undefined && sending === null) void add(file);
  }

  /** Adds `file` as a draft at the end of the card and opens its description form, or says why not. */
  async function add(file: File) {
    if (editor === undefined) return;
    sending = file.name;
    failure = null;
    const answer = await editor.upload(file);
    if (gone) return;
    sending = null;
    // The card may have changed while the file went, so its content is read again now.
    const edit = editor;
    if (edit === undefined) return;
    if (!answer.ok) {
      failure = answer;
      return;
    }
    const images = [...edit.content.images, draftUse(answer.draft)];
    const at = images.length - 1;
    turnTo(at);
    edit.onchange({ ...edit.content, images }, { message: `Picture added: ${answer.name}`, focus: itemId(edit, at) });
    edit.onopen(at);
  }

  function describe(edit: ItemEditor<PicturesContent>, at: number, alt: string, crop: Crop | undefined) {
    const use = edit.content.images[at];
    if (use === undefined) return;
    edit.onchange(
      { ...edit.content, images: edit.content.images.with(at, withCrop(withAlt(use, alt), crop)) },
      {
        message: "Picture changed",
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
          turnTo(to);
          edit.onchange(
            { ...edit.content, images: next },
            { message: `Picture moved, now ${to + 1} of ${next.length}`, focus: itemId(edit, to) },
          );
        },
        onremove: () => {
          const next = list.toSpliced(index, 1);
          turnTo(Math.min(index, next.length - 1));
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

<!-- The carousel's arrows, for readers and in the editor, where they join the tab order only while the card is selected. -->
{#snippet arrows(tabindex?: 0 | -1)}
  <span data-carousel-arrows>
    <IconButton
      type="button"
      variant="outline"
      {tabindex}
      icon="tabler:chevron-left"
      label="Previous picture"
      onclick={() => turn(-1)}
    />
    <IconButton
      type="button"
      variant="outline"
      {tabindex}
      icon="tabler:chevron-right"
      label="Next picture"
      onclick={() => turn(1)}
    />
  </span>
{/snippet}

{#if editor !== undefined}
  {@const edit = editor}
  {@const turning = show !== "mosaic" && count > 1}
  <!-- Over the pictures it is an outline button, which brand's carousel controls draw on the page's ground. -->
  {#snippet addTile(over: boolean)}
    {#if adding}
      {@const attributes = {
        type: "button",
        id: itemId(edit, "add"),
        "data-role": "add-item",
        disabled: sending !== null,
        "aria-busy": sending !== null || undefined,
        "aria-describedby": failure === null ? undefined : `${edit.id}-add-error`,
        onclick: () => chooser?.click(),
      } as const}
      {#if over}
        <Button {...attributes} variant="outline" size="sm">
          {#if sending === null}<Icon name="add" size={16} />Add picture{:else}Adding {sending}…{/if}
        </Button>
      {:else}
        <button {...attributes}>
          {#if sending === null}<Icon name="add" size={16} />Add picture{:else}Adding {sending}…{/if}
        </button>
      {/if}
    {/if}
  {/snippet}
  {#snippet tile(index: number)}
    {@const image = card.images[index]}
    {#if image !== undefined}
      <ItemPopover
        id={itemId(edit, index)}
        open={edit.open === index}
        onopen={(open) => edit.onopen(open ? index : null)}
        label="Edit picture"
        padding={edit.padding}
      >
        {#snippet trigger(props)}
          {@const src = drawingOf(image, owner)}
          <button
            type="button"
            {...props}
            tabindex={edit.active ? 0 : -1}
            data-picture
            class="@container-size"
            data-editable-item
            data-item
            aria-label={tileName(image.alt, index)}
            {@attach contextActions(() => rowsOf(edit, index))}
          >
            <Icon name="tabler:photo" />
            {#if src !== undefined && !broken.has(src)}
              <CroppedImage
                {src}
                name={image.alt.trim() === "" ? "Picture without a description" : image.alt}
                crop={image.crop}
                onbroken={() => broken.add(src)}
              />
            {:else if isDraftImage(image)}
              {@const file = edit.uploaded(image.draft)}
              {#if file !== undefined}
                <span data-caption><span>{file.name}</span><span>{fileSize(file.size)}</span></span>
              {/if}
            {/if}
            {#if image.alt.trim() === ""}<span data-role="missing-alt" aria-hidden="true">No description</span>{/if}
          </button>
        {/snippet}
        {@const file = isDraftImage(image) ? edit.uploaded(image.draft) : undefined}
        {@const src = drawingOf(image, owner)}
        <PictureForm
          alt={image.alt}
          crop={image.crop}
          aspect={aspectFor(size)}
          source={file !== undefined
            ? { file: file.file, pixels: { width: file.width, height: file.height } }
            : src === undefined
              ? undefined
              : { src }}
          refused={refused?.index === index && edit.problem !== undefined
            ? { key: refused.key, reason: edit.problem.reason }
            : undefined}
          onapply={(alt, crop) => describe(edit, index, alt, crop)}
        />
      </ItemPopover>
    {/if}
  {/snippet}
  {#if adding}
    <div class="mt-2">
      <LibraryPicker disabled={sending !== null} onpick={(file) => sending === null && void add(file)} />
    </div>
  {/if}
  <Input
    type="file"
    id={pictureFileId(edit)}
    hidden
    accept={PICTURE_TYPES}
    disabled={sending !== null}
    bind:ref={chooser}
    bind:value={picked}
    onchange={chose}
  />
  {#if card.images.length === 0}
    <Empty.Root>
      <Empty.Header><Empty.Description>No pictures yet.</Empty.Description></Empty.Header>
    </Empty.Root>
    {@render addTile(false)}
  {:else}
    <div
      data-pictures
      data-layout={show}
      role="group"
      aria-roledescription={turning ? "carousel" : undefined}
      aria-label={label}
    >
      {#if show === "mosaic"}
        {@render tile(0)}
        {@render tile(at)}
        {#if count > 2}
          <button
            type="button"
            data-picture
            data-more
            tabindex={edit.active ? 0 : -1}
            aria-label="Show the next picture, {count - 2} more"
            onclick={() => turn(1)}
          >
            <span aria-hidden="true">+{count - 2}</span>
          </button>
        {/if}
      {:else}
        {@render tile(at)}
      {/if}
      {#if turning || adding}
        <div data-carousel-controls>
          {#if turning}<span data-carousel-count aria-live="polite">{at + 1} / {count}</span>{/if}
          {@render addTile(true)}
          {#if turning}{@render arrows(edit.active ? 0 : -1)}{/if}
        </div>
      {/if}
    </div>
  {/if}
  <!-- Said while the picture goes: the add tile's own words change too, but a screen reader may be elsewhere. -->
  <span class="sr-only" aria-live="polite">{sending === null ? "" : `Adding ${sending}…`}</span>
  {#if failure !== null}
    <PictureProblem id="{edit.id}-add-error" message={failure.message} signIn={failure.signIn} />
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
        <PicturePlaceholder alt={image.alt} src={drawingOf(image, owner)} crop={image.crop} />
      {/each}
      {#if count > 2}
        <p data-picture data-more>
          <span aria-hidden="true">+{count - 2}</span><span class="sr-only">and {count - 2} more pictures</span>
        </p>
      {/if}
    {:else if show === "carousel"}
      {@const image = card.images[at]}
      {#if image !== undefined}<PicturePlaceholder
          alt={image.alt}
          src={drawingOf(image, owner)}
          crop={image.crop}
        />{/if}
      <div data-carousel-controls>
        <span data-carousel-count aria-live="polite">{at + 1} / {count}</span>
        {@render arrows()}
      </div>
    {:else if card.images[0] !== undefined}
      <PicturePlaceholder alt={card.images[0].alt} src={drawingOf(card.images[0], owner)} crop={card.images[0].crop} />
    {/if}
  </div>
{/if}
