<!--
  The form a skill opens in the editor (item-popover.svelte): the skill's words. Done hands back the skill, trimmed
  (content.ts skillError), or shows what is wrong; Cancel and Escape leave it as it was.
-->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { SKILLS_LIMITS, skillError } from "#lib/card-board/content.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import ItemFormActions from "./item-form-actions.svelte";

  let {
    skill,
    refused,
    onapply,
    onremove,
  }: {
    /** The skill to edit; absent for a new one. */
    skill?: string;
    /** Why the last save refused this skill. */
    refused?: string | undefined;
    onapply: (skill: string) => void;
    /** Takes it off the card; absent for a new one. */
    onremove?: () => void;
  } = $props();

  const id = $props.id();
  /** The skill as it was when the form opened: what the last save sent, while its refusal shows. */
  const opened = untrack(() => skill) ?? "";
  let value = $state(opened);
  /** Done was pressed once: from then on the field says what is wrong with it as the member types. */
  let checked = $state(false);
  const error = $derived((checked ? skillError(value) : undefined) ?? (value === opened ? refused : undefined));

  /** Done applies the skill, or puts focus back on the field that says what is wrong with it, every time. */
  function done(event: SubmitEvent) {
    event.preventDefault();
    checked = true;
    if (skillError(value) === undefined) onapply(value.trim());
    else void tick().then(() => document.getElementById(`${id}-skill`)?.focus());
  }
</script>

<form class="grid gap-4" novalidate onsubmit={done}>
  <Field.Field data-invalid={error !== undefined || undefined}>
    <Field.Label for="{id}-skill">Skill</Field.Label>
    <Input
      id="{id}-skill"
      maxlength={SKILLS_LIMITS.skill.bytes}
      bind:value
      aria-invalid={error !== undefined || undefined}
      aria-describedby={error === undefined ? `${id}-hint` : `${id}-hint ${id}-error`}
    />
    <Field.Description id="{id}-hint">Up to {SKILLS_LIMITS.skill.graphemes} characters.</Field.Description>
    {#if error !== undefined}<Field.Error id="{id}-error">{error}</Field.Error>{/if}
  </Field.Field>
  <ItemFormActions item="skill" {onremove} />
</form>
