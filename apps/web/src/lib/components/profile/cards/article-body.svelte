<!--
  An article card: what the member saved about a post (its cover, title, description, site and date), linking to it in
  a new tab outside SvelteKit's router (rel="external"), which it says (NEW_TAB_NOTE). The card is a group named by
  its label. The page never fetches the post (packages/lex/docs/decisions/0001-card-grid-format.md). Its cover is
  its picture tile (picture-placeholder.svelte), drawn once it is a library image. Brand's article recipe (data-article) sets the cover beside the words.

  In the editor (`editor`) the title goes nowhere: it is a button (brand's data-editable-item) that opens the card's
  form (article-form.svelte) from a click, Enter or Space; the card's menu opens it too, and then the form's close
  gives focus to the card's cell. The cover stays as it is. The title joins the tab order only while the card is
  selected, after the card's cell. Why the last save refused the card shows under it while the form is closed.
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import type { ArticleContent } from "#lib/card-board/content.ts";
  import { drawingOf } from "#lib/image-library/library-image.ts";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { httpHref } from "#lib/components/markdown-body/display-markdown.ts";
  import ArticleForm from "./article-form.svelte";
  import { articleHost, NEW_TAB_NOTE, publishedDay } from "./bodies.ts";
  import { type ItemEditor, itemId } from "./item-editor.ts";
  import ItemPopover from "./item-popover.svelte";
  import PicturePlaceholder from "./picture-placeholder.svelte";

  let {
    card,
    label,
    owner,
    editor,
  }: {
    /** The card as read, or in the editor as it stands, its cover possibly a draft. */
    card: Omit<CardOf<"article">, "cover"> & ArticleContent;
    label: string;
    /** The DID of the profile the card is on: only its own library images are drawn (library-image.ts). */
    owner: string;
    editor?: ItemEditor<ArticleContent>;
  } = $props();

  function apply(edit: ItemEditor<ArticleContent>, content: ArticleContent) {
    edit.onchange(content, { message: "Article changed" });
    edit.onopen(null);
  }

  const day = $derived(publishedDay(card.publishedAt));
  const href = $derived(httpHref(card.uri));
</script>

<Card.Content data-article role="group" aria-label={label} class="min-h-0 flex-1">
  {#if card.cover !== undefined}<PicturePlaceholder
      alt={card.cover.alt}
      src={drawingOf(card.cover, owner)}
      crop={card.cover.crop}
      label="Cover"
      data-article-cover
    />{/if}
  <!-- Without a cover brand's recipe draws the words as one column. -->
  <div>
    <Card.Title dir="auto">
      {#if editor !== undefined}
        {@const edit = editor}
        <ItemPopover
          id={itemId(edit, 0)}
          open={edit.open === 0}
          onopen={(open) => edit.onopen(open ? 0 : null)}
          label="Edit article"
          padding={edit.padding}
          closeFocus={edit.formFocus}
        >
          {#snippet trigger(props)}
            <button
              type="button"
              {...props}
              tabindex={edit.active ? 0 : -1}
              data-editable-item
              data-item
              aria-label="Edit article: {card.title}"
            >
              {card.title}
            </button>
          {/snippet}
          <ArticleForm
            content={edit.content}
            refused={edit.problem === undefined ? undefined : { key: edit.problem.field, reason: edit.problem.reason }}
            onapply={(next) => apply(edit, next)}
            {owner}
            upload={edit.upload}
            uploaded={edit.uploaded}
          />
        </ItemPopover>
      {:else if href === undefined}
        {card.title}
      {:else}
        <a {href} rel="external noopener noreferrer nofollow ugc" target="_blank" aria-describedby={NEW_TAB_NOTE}
          >{card.title}</a
        >
      {/if}
    </Card.Title>
    {#if card.description !== undefined}
      <Card.Description dir="auto">{card.description}</Card.Description>
    {/if}
    <span data-article-meta>
      {articleHost(card.uri)}{#if day !== undefined && card.publishedAt !== undefined}
        &nbsp;· <time datetime={card.publishedAt}>{day}</time>{/if}
    </span>
  </div>
</Card.Content>
{#if editor?.problem !== undefined && editor.open === null}
  <Field.Error>{editor.problem.reason}</Field.Error>
{/if}
