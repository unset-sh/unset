<!--
  What a report asks: the reason, as native radios so it posts with no script, and the reporter's words. The
  child-safety line points to Cybertip.ca as well, since a report to unset's moderators is not a report to police.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import { CYBERTIP, REPORT_REASONS } from "#lib/profile/report.ts";

  let {
    prefix,
    error,
    maxDetails = 2000,
    children,
  }: { prefix: string; error?: string | undefined; maxDetails?: number; children?: Snippet } = $props();
</script>

<Field.Set>
  <Field.Legend variant="label">What's wrong?</Field.Legend>
  <NativeRadioGroup.Root name="reason" required class="gap-3">
    {#each Object.entries(REPORT_REASONS) as [value, label] (value)}
      <Field.Field orientation="horizontal">
        <NativeRadioGroup.Item {value} id="{prefix}-{value}" />
        <Field.Label for="{prefix}-{value}" class="font-normal">{label}</Field.Label>
      </Field.Field>
    {/each}
  </NativeRadioGroup.Root>
  <Field.Description>
    If a child is in danger right now, call 911. You can also report the sexual exploitation of a child to
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- Cybertip.ca, another site -->
    <a href={CYBERTIP} target="_blank" rel="noopener noreferrer">Cybertip.ca</a>, Canada's national tipline.
  </Field.Description>
</Field.Set>
<Field.Field>
  <Field.Label for="{prefix}-details">Anything moderators should know (optional)</Field.Label>
  <Textarea id="{prefix}-details" name="details" maxlength={maxDetails} rows={3} />
</Field.Field>
{@render children?.()}
{#if error}
  <p role="alert" class="text-destructive text-sm">{error}</p>
{/if}
