<!--
  The form a project opens in the editor (item-popover.svelte): its title, tag, description, address and picture
  (picture-field.svelte, which adds a new one as a draft). The fields start as the project holds them, and Done hands
  back the project they make (content.ts projectOf), or says what is wrong next to each field and puts focus on the
  first; Cancel and Escape leave the
  project as it was. A field the last save refused shows why under it while it holds the value that was refused,
  unless the member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import {
    altError,
    type ImageWrite,
    PROJECTS_LIMITS,
    type ProjectFields,
    type ProjectWrite,
    projectErrors,
    projectFields,
    projectOf,
    withAlt,
  } from "#lib/card-board/content.ts";
  import type { Uploaded, UploadedFile } from "#lib/image-library/upload.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import PictureField from "./picture-field.svelte";

  let {
    item,
    refused,
    onapply,
    owner,
    upload,
    uploaded,
  }: {
    /** The project to edit; absent for a new one. */
    item?: ProjectWrite;
    /** The field of this project the last save refused ("title", "uri", "image"), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (item: ProjectWrite) => void;
    /** The DID of the profile the card is on, whose library images alone the picture field draws. */
    owner: string;
    upload: (file: File) => Promise<Uploaded>;
    uploaded: (draft: string) => UploadedFile | undefined;
  } = $props();

  /** The fields in the order the form shows them, which is the order Done looks for the first wrong one. */
  const ORDER = ["title", "tag", "description", "uri"] as const satisfies readonly (keyof ProjectFields)[];

  const id = $props.id();
  /** The fields as the project held them when the form opened: what the last save sent, while its refusal shows. */
  const opened = projectFields(untrack(() => item));
  const fields = $state({ ...opened });
  let image = $state<ImageWrite | undefined>(untrack(() => item?.image));
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  const errors = $derived(checked ? projectErrors(fields) : {});
  /** What is wrong with `key`: the member's own check, else why the last save refused the value it still holds. */
  const errorOf = (key: keyof ProjectFields) =>
    errors[key] ?? (refused?.key === key && fields[key] === opened[key] ? refused.reason : undefined);
  /** A field's hint, and its error while it has one. */
  const describedBy = (key: keyof ProjectFields, hint: boolean) =>
    [hint ? `${id}-${key}-hint` : "", errorOf(key) === undefined ? "" : `${id}-${key}-error`]
      .filter((each) => each !== "")
      .join(" ") || undefined;

  /** Done applies the project, or puts focus on the first field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    const wrong = projectErrors(fields);
    const first =
      ORDER.find((key) => wrong[key] !== undefined) ??
      (image !== undefined && altError(image.alt) !== undefined ? "image-alt" : undefined);
    if (first === undefined) onapply(projectOf(fields, image === undefined ? undefined : withAlt(image, image.alt)));
    else void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Group>
    <Field.Field data-invalid={errorOf("title") !== undefined || undefined}>
      <Field.Label for="{id}-title">Title</Field.Label>
      <Input
        id="{id}-title"
        maxlength={PROJECTS_LIMITS.itemTitle.bytes}
        bind:value={fields.title}
        aria-invalid={errorOf("title") !== undefined || undefined}
        aria-describedby={describedBy("title", false)}
      />
      {#if errorOf("title") !== undefined}<Field.Error id="{id}-title-error">{errorOf("title")}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("tag") !== undefined || undefined}>
      <Field.Label for="{id}-tag">Tag</Field.Label>
      <Input
        id="{id}-tag"
        maxlength={PROJECTS_LIMITS.tag.bytes}
        bind:value={fields.tag}
        aria-invalid={errorOf("tag") !== undefined || undefined}
        aria-describedby={describedBy("tag", true)}
      />
      <Field.Description id="{id}-tag-hint">Optional, such as a year or a kind of work.</Field.Description>
      {#if errorOf("tag") !== undefined}<Field.Error id="{id}-tag-error">{errorOf("tag")}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("description") !== undefined || undefined}>
      <Field.Label for="{id}-description">Description</Field.Label>
      <Textarea
        id="{id}-description"
        maxlength={PROJECTS_LIMITS.description.bytes}
        bind:value={fields.description}
        aria-invalid={errorOf("description") !== undefined || undefined}
        aria-describedby={describedBy("description", true)}
      />
      <Field.Description id="{id}-description-hint"
        >Optional, up to {PROJECTS_LIMITS.description.graphemes} characters.</Field.Description
      >
      {#if errorOf("description") !== undefined}
        <Field.Error id="{id}-description-error">{errorOf("description")}</Field.Error>
      {/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("uri") !== undefined || undefined}>
      <Field.Label for="{id}-uri">Address</Field.Label>
      <Input
        id="{id}-uri"
        type="url"
        inputmode="url"
        autocomplete="url"
        placeholder="https://"
        maxlength={PROJECTS_LIMITS.uri.bytes}
        bind:value={fields.uri}
        aria-invalid={errorOf("uri") !== undefined || undefined}
        aria-describedby={describedBy("uri", true)}
      />
      <Field.Description id="{id}-uri-hint">Optional. With one, the project is a link.</Field.Description>
      {#if errorOf("uri") !== undefined}<Field.Error id="{id}-uri-error">{errorOf("uri")}</Field.Error>{/if}
    </Field.Field>
    <PictureField
      id="{id}-image"
      label="Picture"
      bind:use={image}
      {checked}
      refused={refused?.key === "image" ? refused.reason : undefined}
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
