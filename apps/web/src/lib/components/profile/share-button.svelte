<!--
  Shares a page's address: the device's own share sheet where the browser has one (navigator.share), else a copy to
  the clipboard. The outcome is read out from a status line; a share the person cancels says nothing.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import IconButton from "#lib/components/icon-button.svelte";

  let { url, name }: { url: string; name: string } = $props();
  let said = $state("");
  // Sharing is script: without it the button would do nothing.
  let ready = $state(false);
  onMount(() => {
    ready = true;
  });

  async function share() {
    said = "";
    if (typeof navigator.share === "function") {
      await navigator.share({ title: name, url }).catch(() => undefined);
      return;
    }
    said = await navigator.clipboard.writeText(url).then(
      () => "Link copied.",
      () => "The link could not be copied.",
    );
  }
</script>

{#if ready}
  <IconButton icon="share" label="Share {name}'s page" variant="ghost" onclick={() => void share()} />
  <span role="status" class="sr-only">{said}</span>
{/if}
