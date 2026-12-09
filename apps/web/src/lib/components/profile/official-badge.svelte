<!--
  The official badge beside the name of one of Unset's own accounts, from the list the root layout loads
  (`officialAccounts`). Nothing for anyone else.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let { did, size = 16 }: { did: string; size?: 16 | 20 } = $props();

  const official = $derived((page.data?.officialAccounts as readonly string[] | undefined)?.includes(did) === true);
</script>

{#if official}
  <span class="text-primary inline-flex shrink-0 align-middle" title="Official Unset account" data-official>
    <Icon name="tabler:rosette-discount-check" {size} label="Official Unset account" />
  </span>
{/if}
