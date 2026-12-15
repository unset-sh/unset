<!--
  One card's cell on a CardBoard (brand's data-board-cell). The board gives it the classes that place it in each packing
  (#lib/card-board/placement.ts), and in the editor its tab stop and name.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...attributes }: HTMLAttributes<HTMLElement> & { children: Snippet } = $props();
</script>

<article data-board-cell {...attributes}>
  {@render children()}
</article>
