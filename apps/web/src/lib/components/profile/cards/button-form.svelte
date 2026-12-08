<!--
  The form a contact button opens in the editor (item-popover.svelte): its type (a link or an email), the address of
  that type, its label and, for a link, a preset, which gives the button its own words and icon when it has no label.
  Switching type keeps what was typed in the other address. Done hands back the button the fields make (content.ts
  buttonOf), or says what is wrong next to each field and puts focus on the first; Cancel and Escape leave the button
  as it was. A field the last save refused shows why under it while it holds the value that was refused, unless the
  member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import type { ContactButton } from "#lib/card-board/cards.ts";
  import { buttonErrors, buttonFields, buttonOf, CONTACT_LIMITS, CONTACT_PRESETS } from "#lib/card-board/content.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import * as RadioGroup from "@unset-sh/ui/components/ui/radio-group/index.js";
  import { PRESETS } from "./bodies.ts";

  let {
    button,
    refused,
    onapply,
  }: {
    /** The button to edit; absent for a new one. */
    button?: ContactButton;
    /** The field of this button the last save refused ("uri", "address", "label", "preset"), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (button: ContactButton) => void;
  } = $props();

  const id = $props.id();
  /** The fields as the button held them when the form opened: what the last save sent, while its refusal shows. */
  const opened = buttonFields(untrack(() => button));
  const fields = $state({ ...opened });
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  const errors = $derived(checked ? buttonErrors(fields) : {});
  /** Why the last save refused `key`, while the button is still of the type it was and the field holds that value. */
  const refusedFor = (key: "uri" | "address" | "label" | "preset") =>
    refused?.key === key && fields.type === opened.type && fields[key] === opened[key] ? refused.reason : undefined;
  /** The error under the address field of the type the form makes. */
  const addressError = $derived(
    fields.type === "link" ? (errors.uri ?? refusedFor("uri")) : (errors.address ?? refusedFor("address")),
  );
  const labelError = $derived(errors.label ?? refusedFor("label"));
  const presetError = $derived(refusedFor("preset"));

  /** The first field of the form that says what is wrong with it, by its id's ending. */
  function firstWrong(): "uri" | "address" | "label" | undefined {
    const wrong = buttonErrors(fields);
    if (fields.type === "link" && wrong.uri !== undefined) return "uri";
    if (fields.type === "email" && wrong.address !== undefined) return "address";
    return wrong.label === undefined ? undefined : "label";
  }

  /** Done applies the button, or puts focus on the first field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    const first = firstWrong();
    if (first === undefined) onapply(buttonOf(fields));
    else void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Group>
    <Field.Set>
      <Field.Legend variant="label">Type</Field.Legend>
      <RadioGroup.Root
        orientation="horizontal"
        class="flex gap-4"
        bind:value={() => fields.type, (value) => (fields.type = value === "email" ? "email" : "link")}
      >
        <Field.Field orientation="horizontal">
          <RadioGroup.Item value="link" id="{id}-type-link" />
          <Field.Label for="{id}-type-link">Link</Field.Label>
        </Field.Field>
        <Field.Field orientation="horizontal">
          <RadioGroup.Item value="email" id="{id}-type-email" />
          <Field.Label for="{id}-type-email">Email</Field.Label>
        </Field.Field>
      </RadioGroup.Root>
    </Field.Set>
    <Field.Field data-invalid={addressError !== undefined || undefined}>
      {#if fields.type === "link"}
        <Field.Label for="{id}-uri">Address</Field.Label>
        <Input
          id="{id}-uri"
          type="url"
          inputmode="url"
          autocomplete="url"
          placeholder="https://"
          maxlength={CONTACT_LIMITS.uri.bytes}
          bind:value={fields.uri}
          aria-invalid={addressError !== undefined || undefined}
          aria-describedby={addressError === undefined ? undefined : `${id}-address-error`}
        />
      {:else}
        <Field.Label for="{id}-address">Email address</Field.Label>
        <Input
          id="{id}-address"
          type="email"
          autocomplete="email"
          placeholder="name@example.com"
          maxlength={CONTACT_LIMITS.address.bytes}
          bind:value={fields.address}
          aria-invalid={addressError !== undefined || undefined}
          aria-describedby={addressError === undefined ? undefined : `${id}-address-error`}
        />
      {/if}
      {#if addressError !== undefined}<Field.Error id="{id}-address-error">{addressError}</Field.Error>{/if}
    </Field.Field>
    {#if fields.type === "link"}
      <Field.Field data-invalid={presetError !== undefined || undefined}>
        <Field.Label for="{id}-preset">Preset</Field.Label>
        <NativeSelect.Root
          id="{id}-preset"
          class="w-full"
          bind:value={
            () => fields.preset, (value) => (fields.preset = CONTACT_PRESETS.find((each) => each === value) ?? "none")
          }
          aria-describedby={presetError === undefined ? `${id}-preset-hint` : `${id}-preset-hint ${id}-preset-error`}
        >
          <NativeSelect.Option value="none">None</NativeSelect.Option>
          {#each CONTACT_PRESETS as preset (preset)}
            <NativeSelect.Option value={preset}>{PRESETS[preset].label}</NativeSelect.Option>
          {/each}
        </NativeSelect.Root>
        <Field.Description id="{id}-preset-hint">A preset gives the button its words and icon.</Field.Description>
        {#if presetError !== undefined}<Field.Error id="{id}-preset-error">{presetError}</Field.Error>{/if}
      </Field.Field>
    {/if}
    <Field.Field data-invalid={labelError !== undefined || undefined}>
      <Field.Label for="{id}-label">Label</Field.Label>
      <Input
        id="{id}-label"
        maxlength={CONTACT_LIMITS.label.bytes}
        bind:value={fields.label}
        aria-invalid={labelError !== undefined || undefined}
        aria-describedby={labelError === undefined ? `${id}-label-hint` : `${id}-label-error`}
      />
      <Field.Description id="{id}-label-hint"
        >Optional, up to {CONTACT_LIMITS.label.graphemes} characters. Replaces the preset's words.</Field.Description
      >
      {#if labelError !== undefined}<Field.Error id="{id}-label-error">{labelError}</Field.Error>{/if}
    </Field.Field>
  </Field.Group>
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
