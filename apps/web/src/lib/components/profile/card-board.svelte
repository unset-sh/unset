<!--
  A page's grid (#lib/card-board/layout.ts): five columns on a wide screen, one below that. Its children are BoardCells
  in the page's reading order (the order `arrange` returns), which the one narrow column shows them in; on a wide screen each
  sits at its own cell.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();
</script>

<div class="grid grid-cols-1 gap-6 lg:grid-cols-5">
  {@render children()}
</div>
