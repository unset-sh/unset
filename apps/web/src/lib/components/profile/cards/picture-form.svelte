<!--
  The form a picture opens in the editor (item-popover.svelte): its description, which a screen reader reads in its
  place, and its crop (crop-field.svelte) when the picture can be drawn. The fields start as the picture holds them,
  and Done hands back the description and crop, or says what is wrong under the field and puts focus on it;
  Cancel and Escape leave the picture as it was. Why the last save refused this picture shows while the description
  is the one that save sent: under the field when the save named it, else above the field (a picture listed twice).
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { type ComponentProps, tick, untrack } from "svelte";
  import type { Crop } from "#lib/card-board/cards.ts";
  import type { Aspect } from "#lib/image-library/crop.ts";
  import { altError, PICTURES_LIMITS } from "#lib/card-board/content.ts";
  import CropField from "../../image-library/crop-field.svelte";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";

  let {
    alt,
    crop,
    source,
    aspect,
    refused,
    onapply,
  }: {
    /** The picture's description as it stands. */
    alt: string;
    /** Its crop as it stands, or undefined for the whole picture. */
    crop: Crop | undefined;
    /** Where to draw it from for cropping, or undefined when it cannot be drawn (a draft from before a reload). */
    source: ComponentProps<typeof CropField>["source"] | undefined;
    /** The shape a first crop takes (crop-field.svelte). */
    aspect: Aspect;
    /** The part of this picture the last save refused ("alt", or none for the picture as a whole), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (alt: string, crop: Crop | undefined) => void;
  } = $props();

  const id = $props.id();
  /** The description when the form opened: what the last save sent, while its refusal shows. */
  const opened = untrack(() => alt);
  let value = $state(opened);
  let cropped = $state(untrack(() => crop));
  /** Done was pressed once: from then on the field says what is wrong with it as the member types. */
  let checked = $state(false);
  const stillRefused = $derived(refused !== undefined && value === opened ? refused : undefined);
  const error = $derived(
    (checked ? altError(value) : undefined) ?? (stillRefused?.key === "alt" ? stillRefused.reason : undefined),
  );
  /** Why the save refused the picture as a whole, not its description. */
  const pictureError = $derived(
    stillRefused !== undefined && stillRefused.key !== "alt" ? stillRefused.reason : undefined,
  );
  const describedBy = $derived(
    [`${id}-hint`, error === undefined ? "" : `${id}-error`, pictureError === undefined ? "" : `${id}-picture`]
      .filter((each) => each !== "")
      .join(" "),
  );

  /** Done applies the description, or puts focus back on the field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    if (altError(value) === undefined) onapply(value, cropped);
    else void tick().then(() => document.getElementById(`${id}-alt`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  {#if pictureError !== undefined}<Field.Error id="{id}-picture">{pictureError}</Field.Error>{/if}
  <Field.Field data-invalid={error !== undefined || undefined}>
    <Field.Label for="{id}-alt">Description</Field.Label>
    <Textarea
      id="{id}-alt"
      maxlength={PICTURES_LIMITS.alt.bytes}
      bind:value
      aria-invalid={error !== undefined || undefined}
      aria-describedby={describedBy}
    />
    <Field.Description id="{id}-hint"
      >What the picture shows, for people who can't see it. Up to {PICTURES_LIMITS.alt.graphemes.toLocaleString("en")}
      characters.</Field.Description
    >
    {#if error !== undefined}<Field.Error id="{id}-error">{error}</Field.Error>{/if}
  </Field.Field>
  {#if source !== undefined}
    <CropField {id} {source} {aspect} crop={cropped} onchange={(next) => (cropped = next)} />
  {/if}
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
