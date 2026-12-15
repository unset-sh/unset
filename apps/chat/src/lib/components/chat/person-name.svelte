<!--
  A chat partner by their public unset.sh name, asked of the door once per chat id, with the official badge for one of
  unset's own accounts and a "New member" tag for one still under the new-member limits. The chat id itself is never shown. The name is the person's own text: Svelte escapes it.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import type { Partner } from "../../../domain/conversations.ts";

  let { names, chatId }: { names: (chatId: string) => Promise<Partner | null>; chatId: string } = $props();
</script>

{#await names(chatId)}
  <span>…</span>
{:then partner}
  <span class="truncate">{partner?.name ?? "unset member"}</span>{#if partner?.official}<Icon
      name="tabler:rosette-discount-check"
      size={16}
      class="inline shrink-0 text-primary"
      label="Official unset account"
    />{/if}{#if partner?.newMember}<Badge variant="outline" class="ms-1.5 shrink-0 font-normal">New member</Badge>{/if}
{/await}
