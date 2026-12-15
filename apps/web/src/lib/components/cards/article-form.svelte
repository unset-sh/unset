<!--
  The form an article card opens in the editor (item-popover.svelte): address, title, description, day and cover
  (picture-field.svelte). Pasting or leaving an https address fills the empty fields and the cover from the page
  (link-preview.ts), never what the member typed. Done hands back the article (content.ts articleOf) or shows what is wrong next to each field;
  Cancel and Escape leave the card as it was. A field the last save refused shows why while it holds the refused value.
-->
<script lang="ts">
  import IconButton from "../icon-button.svelte";
  import { tick, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { type Filled, fillFrom, readable, readPreview } from "#lib/card-board/link-preview.ts";
  import {
    ARTICLE_LIMITS,
    type ArticleContent,
    type ArticleFields,
    altError,
    articleErrors,
    articleFields,
    articleOf,
    draftUse,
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
  /** The date field holds a day the browser cannot read yet (typed in part), which gives value "", so `validity.badInput` tells it from an empty field and it is never saved as no date. */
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

  /** What autofill is doing or found, under the address. */
  let note = $state("");
  let reading = $state(false);
  /** The address autofill last read, so leaving the field again does not read it twice. */
  let lastRead = untrack(() => content.uri.trim());
  let filled: Filled = {};
  let gone = false;
  $effect(() => () => {
    gone = true;
  });

  /** Fills the empty fields and the cover from the page at the address, when it is a new https address. */
  async function autofill() {
    const address = fields.uri.trim();
    if (reading || address === lastRead || !readable(address)) return;
    lastRead = address;
    reading = true;
    note = "Reading the page…";
    const read = await readPreview(address, resolve("/(app)/me/link-previews"));
    if (gone) return;
    reading = false;
    if (fields.uri.trim() !== address) {
      note = "";
      return void autofill();
    }
    if (!read.ok) {
      note = read.message;
      return;
    }
    const result = fillFrom(fields, read.preview, filled);
    Object.assign(fields, result.fields);
    filled = { ...filled, ...result.filled };
    const wrote = Object.keys(result.filled).length > 0;
    const { picture, pictureAlt } = read.preview;
    if (picture === undefined || cover !== undefined) {
      note = wrote ? "Filled in from the page." : "The page didn't say more. Fill in the rest yourself.";
      return;
    }
    note = "Adding the page's picture…";
    const added = await upload(picture);
    if (gone) return;
    if (added.ok && cover === undefined) cover = { ...draftUse(added.draft), alt: pictureAlt ?? "" };
    note = added.ok ? "Filled in from the page." : `Filled in from the page. ${added.message}`;
  }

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
        onchange={autofill}
        onpaste={() => setTimeout(() => void autofill())}
        aria-invalid={errorOf("uri") !== undefined || undefined}
        aria-describedby={describedBy("uri", true)}
      />
      <Field.Description id="{id}-uri-hint" aria-live="polite"
        >{note === "" ? "Paste the link, and unset fills in the rest from the page." : note}</Field.Description
      >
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
