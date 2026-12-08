<!--
  The form an article card opens in the editor (item-popover.svelte): the article's address, title, description, the
  day it came out and its cover (picture-field.svelte, which adds a new one as a draft). The fields start as the card
  holds them, and Done hands back the article they make (content.ts articleOf, which keeps its stored time while the
  day stays), or says what is wrong next to each field and puts focus on the first; Cancel and Escape leave the card as it was. A field the last save refused
  shows why under it while it holds the value that was refused, unless the member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import {
    ARTICLE_LIMITS,
    type ArticleContent,
    type ArticleFields,
    altError,
    articleErrors,
    articleFields,
    articleOf,
    type ImageWrite,
    withAlt,
  } from "#lib/card-board/content.ts";
  import type { Uploaded, UploadedFile } from "#lib/image-library/upload.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import PictureField from "./picture-field.svelte";

  let {
    content,
    refused,
    onapply,
    owner,
    upload,
    uploaded,
  }: {
    content: ArticleContent;
    /** The field the last save refused ("uri", "publishedAt", "cover"), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (content: ArticleContent) => void;
    /** The DID of the profile the card is on, whose library images alone the picture field draws. */
    owner: string;
    upload: (file: File) => Promise<Uploaded>;
    uploaded: (draft: string) => UploadedFile | undefined;
  } = $props();

  /** The fields in the order the form shows them, which is the order Done looks for the first wrong one. */
  const ORDER = ["uri", "title", "description", "published"] as const satisfies readonly (keyof ArticleFields)[];
  /** The content's name for each field, as a refusal names it. */
  const SAVED_AS: Record<keyof ArticleFields, string> = {
    uri: "uri",
    title: "title",
    description: "description",
    published: "publishedAt",
  };

  const id = $props.id();
  /** The fields as the card held them when the form opened: what the last save sent, while its refusal shows. */
  const opened = articleFields(untrack(() => content));
  const fields = $state({ ...opened });
  let cover = $state<ImageWrite | undefined>(untrack(() => content.cover));
  /** Why the last save refused the cover ("cover", or a part of it such as "cover/alt"). */
  const coverRefused = $derived(
    refused?.key === "cover" || refused?.key?.startsWith("cover/") === true ? refused.reason : undefined,
  );
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  /**
   * The date field holds a day the browser cannot read yet (a part typed, a part not), which its value gives as ""
   * (HTML's date input: an invalid value sanitises to the empty string), so it is told from an empty field by its
   * `validity.badInput` and never saved as no date.
   */
  let partDate = $state(false);
  let dateBox = $state<HTMLInputElement | null>(null);
  /** Reads the date field's state; a browser may fire no input event while a part of the day is typed. */
  const readDate = () => (partDate = dateBox?.validity.badInput ?? false);
  const PART_DATE = "Enter a full date, or clear it.";
  const errors = $derived(checked ? { ...articleErrors(fields), ...(partDate ? { published: PART_DATE } : {}) } : {});
  /** What is wrong with `key`: the member's own check, else why the last save refused the value it still holds. */
  const errorOf = (key: keyof ArticleFields) =>
    errors[key] ?? (refused?.key === SAVED_AS[key] && fields[key] === opened[key] ? refused.reason : undefined);
  /** A field's hint, and its error while it has one. */
  const describedBy = (key: keyof ArticleFields, hint: boolean) =>
    [hint ? `${id}-${key}-hint` : "", errorOf(key) === undefined ? "" : `${id}-${key}-error`]
      .filter((each) => each !== "")
      .join(" ") || undefined;

  /** Done applies the article, or puts focus on the first field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    readDate();
    const wrong = { ...articleErrors(fields), ...(partDate ? { published: PART_DATE } : {}) };
    const first =
      ORDER.find((key) => wrong[key] !== undefined) ??
      (cover !== undefined && altError(cover.alt) !== undefined ? "cover-alt" : undefined);
    if (first === undefined)
      onapply(articleOf(fields, content, cover === undefined ? undefined : withAlt(cover, cover.alt)));
    else void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Group>
    <Field.Field data-invalid={errorOf("uri") !== undefined || undefined}>
      <Field.Label for="{id}-uri">Address</Field.Label>
      <Input
        id="{id}-uri"
        type="url"
        inputmode="url"
        autocomplete="url"
        placeholder="https://"
        maxlength={ARTICLE_LIMITS.uri.bytes}
        bind:value={fields.uri}
        aria-invalid={errorOf("uri") !== undefined || undefined}
        aria-describedby={describedBy("uri", false)}
      />
      {#if errorOf("uri") !== undefined}<Field.Error id="{id}-uri-error">{errorOf("uri")}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("title") !== undefined || undefined}>
      <Field.Label for="{id}-title">Title</Field.Label>
      <Input
        id="{id}-title"
        maxlength={ARTICLE_LIMITS.title.bytes}
        bind:value={fields.title}
        aria-invalid={errorOf("title") !== undefined || undefined}
        aria-describedby={describedBy("title", false)}
      />
      {#if errorOf("title") !== undefined}<Field.Error id="{id}-title-error">{errorOf("title")}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("description") !== undefined || undefined}>
      <Field.Label for="{id}-description">Description</Field.Label>
      <Textarea
        id="{id}-description"
        maxlength={ARTICLE_LIMITS.description.bytes}
        bind:value={fields.description}
        aria-invalid={errorOf("description") !== undefined || undefined}
        aria-describedby={describedBy("description", true)}
      />
      <Field.Description id="{id}-description-hint"
        >Optional, up to {ARTICLE_LIMITS.description.graphemes} characters.</Field.Description
      >
      {#if errorOf("description") !== undefined}
        <Field.Error id="{id}-description-error">{errorOf("description")}</Field.Error>
      {/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("published") !== undefined || undefined}>
      <Field.Label for="{id}-published">Published</Field.Label>
      <Input
        id="{id}-published"
        type="date"
        bind:value={fields.published}
        bind:ref={dateBox}
        oninput={readDate}
        onblur={readDate}
        aria-invalid={errorOf("published") !== undefined || undefined}
        aria-describedby={describedBy("published", true)}
      />
      <Field.Description id="{id}-published-hint">Optional.</Field.Description>
      {#if errorOf("published") !== undefined}
        <Field.Error id="{id}-published-error">{errorOf("published")}</Field.Error>
      {/if}
    </Field.Field>
    <PictureField
      id="{id}-cover"
      label="Cover"
      bind:use={cover}
      {checked}
      refused={coverRefused}
      {owner}
      {upload}
      {uploaded}
    />
  </Field.Group>
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
