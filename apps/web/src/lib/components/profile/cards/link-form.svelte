<!--
  The form a link opens in the editor (item-popover.svelte): its address, its label and its icon. The fields start as
  the link holds them, and Done hands back the link they make (content.ts linkOf), or says what is wrong next to each
  field and puts focus on the first; Cancel and Escape leave the link as it was. Automatic leaves the icon to the
  address, and shows the one the page would draw (bodies.ts linkIconName). A field the last save refused shows why
  under it, until the member's own check says something else.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import type { LinkIconName, LinkItem } from "#lib/card-board/cards.ts";
  import { LINK_ICON_NAMES, LINKS_LIMITS, linkErrors, linkFields, linkOf } from "#lib/card-board/content.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import * as Popover from "#lib/components/ui/popover/index.js";
  import * as ToggleGroup from "#lib/components/ui/toggle-group/index.js";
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
  const fields = $state(linkFields(untrack(() => item)));
  /** Done was pressed once: from then on each field says what is wrong with it as the member types. */
  let checked = $state(false);
  const errors = $derived(checked ? linkErrors(fields) : {});
  const uriError = $derived(errors.uri ?? (refused?.key === "uri" ? refused.reason : undefined));
  const labelError = $derived(errors.label ?? (refused?.key === "label" ? refused.reason : undefined));
  const iconError = $derived(refused?.key === "icon" ? refused.reason : undefined);

  const focus: Attachment<HTMLElement> = (node) => node.focus();

  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    if (Object.keys(linkErrors(fields)).length === 0) onapply(linkOf(fields, item));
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
        {@attach checked && errors.uri !== undefined ? focus : undefined}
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
        {@attach checked && errors.uri === undefined && errors.label !== undefined ? focus : undefined}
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
      {#if iconError !== undefined}<Field.Error>{iconError}</Field.Error>{/if}
    </Field.Set>
  </Field.Group>
  <div class="flex justify-end gap-2">
    <Popover.Close>
      {#snippet child({ props })}<Button {...props} variant="outline" size="sm">Cancel</Button>{/snippet}
    </Popover.Close>
    <Button type="submit" size="sm">Done</Button>
  </div>
</form>
