<!--
  The form a skill opens in the editor (item-popover.svelte): the skill's words. The field starts as the skill holds
  them, and Done hands back the skill (trimmed), or says what is wrong under the field and puts focus on it (content.ts
  skillError); Cancel and Escape leave the skill as it was. The last save's refusal shows under the field while it
  holds the value that was refused, unless the member's own check says something else.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { tick, untrack } from "svelte";
  import { SKILLS_LIMITS, skillError } from "#lib/card-board/content.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";

  let {
    skill,
    refused,
    onapply,
  }: {
    /** The skill to edit; absent for a new one. */
    skill?: string;
    /** Why the last save refused this skill. */
    refused?: string | undefined;
    onapply: (skill: string) => void;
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
  <div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
    <Popover.Close>
      {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
    </Popover.Close>
    <IconButton type="submit" icon="done" label="Done" />
  </div>
</form>
