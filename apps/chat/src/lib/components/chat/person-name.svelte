<!--
  A chat partner by their public unset.sh name (old ADR 0107), asked of the door once per chat id, with the official
  badge for one of unset's own accounts (Alex, 2026-12-08). The chat id itself is never shown (old ADR 0010). The
  name is the person's own text: Svelte escapes it.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import type { Partner } from "../../../core/conversations.ts";

  let { names, chatId }: { names: (chatId: string) => Promise<Partner | null>; chatId: string } = $props();
</script>

{#await names(chatId)}
  <span>…</span>
{:then partner}
  <span class="truncate">{partner?.name ?? "Unset member"}</span>{#if partner?.official}<Icon
      name="tabler:rosette-discount-check"
      size={16}
      class="inline shrink-0 text-primary"
      label="Official Unset account"
    />{/if}
{/await}
