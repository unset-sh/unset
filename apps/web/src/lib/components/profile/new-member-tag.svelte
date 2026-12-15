<!--
  The "New member" tag beside the name of a member still under the new-account limits (API GET /me/trust). Text in an
  outline badge, apart from the official badge's icon. Nothing for anyone else.
-->
<script lang="ts">
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";

  let { show = false }: { show?: boolean } = $props();
</script>

{#if show}
  <Badge variant="outline" class="ms-1.5 align-middle font-normal" data-new-member>New member</Badge>
{/if}
