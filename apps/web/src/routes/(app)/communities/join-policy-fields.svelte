<!-- How people join a community, as native radios so the form works with no script. -->
<script lang="ts">
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  import type { JoinPolicy } from "#lib/server/accounts/index.ts";
  import { JOIN_POLICIES } from "./join-policy.ts";

  let { current }: { current: JoinPolicy } = $props();
  const row =
    "flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring";
</script>

<fieldset class="m-0 grid gap-3 border-0 p-0">
  <legend class="mb-3 text-sm font-medium">How people join</legend>
  <NativeRadioGroup.Root name="joinPolicy" value={current} required class="grid gap-3">
    {#each JOIN_POLICIES as choice (choice.value)}
      <label class={row}>
        <NativeRadioGroup.Item
          value={choice.value}
          aria-labelledby="join-{choice.value}"
          aria-describedby="join-{choice.value}-hint"
        />
        <span class="grid">
          <span id="join-{choice.value}" class="font-medium">{choice.label}</span>
          <span id="join-{choice.value}-hint" class="text-sm text-muted-foreground">{choice.hint}</span>
        </span>
      </label>
    {/each}
  </NativeRadioGroup.Root>
</fieldset>
