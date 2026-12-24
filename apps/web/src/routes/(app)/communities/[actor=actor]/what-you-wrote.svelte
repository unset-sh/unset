<!-- What a member wrote into a form that has no place for it any more, to copy: each text under the label it had. -->
<script lang="ts">
  let { entries }: { entries: readonly { readonly label: string; readonly text: string }[] } = $props();
</script>

{#if entries.length > 0}
  <section aria-labelledby="wrote-title" class="flex flex-col gap-3">
    <h2 id="wrote-title" class="text-sm font-medium">What you wrote</h2>
    <dl class="m-0 flex flex-col gap-3 text-sm wrap-anywhere">
      {#each entries as entry, index (index)}
        <div>
          <dt class="text-muted-foreground">{entry.label}</dt>
          <dd class="m-0 whitespace-pre-line">{entry.text}</dd>
        </div>
      {/each}
    </dl>
  </section>
{/if}
