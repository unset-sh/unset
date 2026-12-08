<!--
  The form an embed card opens in the editor (item-popover.svelte): the share link and an optional title. Done hands
  back the embed they make (content.ts embedOf), or says what is wrong next to each field and puts focus on the first;
  Cancel and Escape leave the card as it was. A field the last save refused shows why under it while it holds the value
  that was refused, unless the member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import {
    EMBED_LIMITS,
    type EmbedContent,
    type EmbedFields,
    embedErrors,
    embedFields,
    embedOf,
  } from "#lib/card-board/content.ts";
  import { FRAME_SITES } from "#lib/embeds/providers.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";

  let {
    content,
    refused,
    onapply,
  }: {
    content: EmbedContent;
    /** The field the last save refused ("uri" or "title"), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (content: EmbedContent) => void;
  } = $props();

  const ORDER = ["uri", "title"] as const satisfies readonly (keyof EmbedFields)[];
  const id = $props.id();
  const opened = embedFields(untrack(() => content));
  const fields = $state({ ...opened });
  let checked = $state(false);
  const errors = $derived(checked ? embedErrors(fields) : {});
  const errorOf = (key: keyof EmbedFields) =>
    errors[key] ?? (refused?.key === key && fields[key] === opened[key] ? refused.reason : undefined);
  const describedBy = (key: keyof EmbedFields) =>
    [`${id}-${key}-hint`, errorOf(key) === undefined ? "" : `${id}-${key}-error`]
      .filter((each) => each !== "")
      .join(" ");

  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    const wrong = embedErrors(fields);
    const first = ORDER.find((key) => wrong[key] !== undefined);
    if (first === undefined) onapply(embedOf(fields));
    else void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Group>
    <Field.Field data-invalid={errorOf("uri") !== undefined || undefined}>
      <Field.Label for="{id}-uri">Share link</Field.Label>
      <Input
        id="{id}-uri"
        type="url"
        inputmode="url"
        autocomplete="url"
        placeholder="https://"
        maxlength={EMBED_LIMITS.uri.bytes}
        bind:value={fields.uri}
        aria-invalid={errorOf("uri") !== undefined || undefined}
        aria-describedby={describedBy("uri")}
      />
      <Field.Description id="{id}-uri-hint">From {FRAME_SITES.join(", ")}.</Field.Description>
      {#if errorOf("uri") !== undefined}<Field.Error id="{id}-uri-error">{errorOf("uri")}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={errorOf("title") !== undefined || undefined}>
      <Field.Label for="{id}-title">Title</Field.Label>
      <Input
        id="{id}-title"
        maxlength={EMBED_LIMITS.title.bytes}
        bind:value={fields.title}
        aria-invalid={errorOf("title") !== undefined || undefined}
        aria-describedby={describedBy("title")}
      />
      <Field.Description id="{id}-title-hint"
        >Optional. Shown before it plays, and read out by screen readers.</Field.Description
      >
      {#if errorOf("title") !== undefined}<Field.Error id="{id}-title-error">{errorOf("title")}</Field.Error>{/if}
    </Field.Field>
  </Field.Group>
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
