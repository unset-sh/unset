<!--
  A chat partner by their public unset.sh name (old ADR 0107), asked of the door once per chat id. The chat id itself
  is never shown (old ADR 0010). The name is the person's own text: Svelte escapes it.
-->
<script lang="ts">
  let { names, chatId }: { names: (chatId: string) => Promise<string | null>; chatId: string } = $props();
</script>

{#await names(chatId)}
  <span>…</span>
{:then name}
  <span class="truncate">{name ?? "Unset member"}</span>
{/await}
