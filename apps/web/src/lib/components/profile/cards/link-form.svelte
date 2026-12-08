<!--
  The form a link opens in the editor (item-popover.svelte): its address, its label and its icon. The fields start as
  the link holds them, and Done hands back the link they make (content.ts linkOf), or says what is wrong next to each
  field and puts focus on the first; Cancel and Escape leave the link as it was. Automatic leaves the icon to the
  address, and shows the one the page would draw (bodies.ts linkIconName). A field the last save refused shows why
  under it while it holds the value that was refused, unless the member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import type { LinkIconName, LinkItem } from "#lib/card-board/cards.ts";
  import { LINK_ICON_NAMES, LINKS_LIMITS, linkErrors, linkFields, linkOf } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import * as ToggleGroup from "@unset-sh/ui/components/ui/toggle-group/index.js";
  import { linkIcon } from "./bodies.ts";

  let {
    item,
    refused,
    onapply,
  }: {
    /** The link to edit; absent for a new one. */
    item?: LinkItem;
    /** The field of this link the last save refused ("uri", "label", "icon"), and why. */
    refused?: { key: string | undefined; reason: string } | undefined;
    onapply: (item: LinkItem) => void;
  } = $props();

  /** What each icon is called, for its toggle's accessible name. */
  const ICON_NAMES: Record<LinkIconName, string> = {
    website: "Website",
    link: "Link",
    email: "Email",
    bluesky: "Bluesky",
    github: "GitHub",
    tangled: "Tangled",
    leaflet: "Leaflet",
    mastodon: "Mastodon",
    matrix: "Matrix",
  };

  const id = $props.id();
  /** The fields as the link held them when the form opened: what the last save sent, while its refusal shows. */
  const opened = linkFields(untrack(() => item));
  const fields = $state({ ...opened });
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  const errors = $derived(checked ? linkErrors(fields) : {});
  /** Why the last save refused `key`, while that field still holds the value it refused. */
  const refusedFor = (key: keyof typeof opened) =>
    refused?.key === key && fields[key] === opened[key] ? refused.reason : undefined;
  const uriError = $derived(errors.uri ?? refusedFor("uri"));
  const labelError = $derived(errors.label ?? refusedFor("label"));
  const iconError = $derived(refusedFor("icon"));

  /** Done applies the link, or puts focus on the first field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    const wrong = linkErrors(fields);
    const first = wrong.uri !== undefined ? "uri" : wrong.label !== undefined ? "label" : undefined;
    if (first === undefined) onapply(linkOf(fields, item));
    else void tick().then(() => document.getElementById(`${id}-${first}`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Group>
    <Field.Field data-invalid={uriError !== undefined || undefined}>
      <Field.Label for="{id}-uri">Address</Field.Label>
      <Input
        id="{id}-uri"
        type="url"
        inputmode="url"
        autocomplete="url"
        placeholder="https://"
        maxlength={LINKS_LIMITS.uri.bytes}
        bind:value={fields.uri}
        aria-invalid={uriError !== undefined || undefined}
        aria-describedby={uriError === undefined ? undefined : `${id}-uri-error`}
      />
      {#if uriError !== undefined}<Field.Error id="{id}-uri-error">{uriError}</Field.Error>{/if}
    </Field.Field>
    <Field.Field data-invalid={labelError !== undefined || undefined}>
      <Field.Label for="{id}-label">Label</Field.Label>
      <Input
        id="{id}-label"
        maxlength={LINKS_LIMITS.label.bytes}
        bind:value={fields.label}
        aria-invalid={labelError !== undefined || undefined}
        aria-describedby={labelError === undefined ? `${id}-label-hint` : `${id}-label-error`}
      />
      <Field.Description id="{id}-label-hint"
        >Optional, up to {LINKS_LIMITS.label.graphemes} characters. Without one, the link shows its site.</Field.Description
      >
      {#if labelError !== undefined}<Field.Error id="{id}-label-error">{labelError}</Field.Error>{/if}
    </Field.Field>
    <Field.Set data-invalid={iconError !== undefined || undefined}>
      <Field.Legend variant="label">Icon</Field.Legend>
      <ToggleGroup.Root
        type="single"
        variant="outline"
        size="sm"
        spacing={1}
        class="flex-wrap"
        aria-describedby={iconError === undefined ? undefined : `${id}-icon-error`}
        bind:value={
          () => fields.icon, (value) => (fields.icon = LINK_ICON_NAMES.find((name) => name === value) ?? "automatic")
        }
      >
        <ToggleGroup.Item value="automatic" aria-label="Automatic, from the address">
          <Icon name={linkIcon({ uri: fields.uri.trim() })} size={16} />
          Auto
        </ToggleGroup.Item>
        {#each LINK_ICON_NAMES as name (name)}
          <ToggleGroup.Item value={name} aria-label={ICON_NAMES[name]}>
            <Icon name={linkIcon({ uri: "", icon: name })} size={16} />
          </ToggleGroup.Item>
        {/each}
      </ToggleGroup.Root>
      {#if iconError !== undefined}<Field.Error id="{id}-icon-error">{iconError}</Field.Error>{/if}
    </Field.Set>
  </Field.Group>
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
