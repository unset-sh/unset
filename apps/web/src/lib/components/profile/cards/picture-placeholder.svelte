<!--
  A picture the page cannot draw yet: the API sends a picture's library reference and description, and no address to
  load it from. It stands in with brand's photo icon and the description, and is named by that description, so a
  screen reader hears what the picture shows.
-->
<script lang="ts">
  import { Icon } from "#lib/components/icon/index.js";

  let { alt, class: className }: { alt: string; class?: string } = $props();

  const name = $derived(alt.trim() === "" ? "Picture without a description" : alt);
</script>

<div
  role="img"
  aria-label={name}
  class={["flex min-h-0 flex-col items-center justify-center gap-2 p-3 text-center", className]}
>
  <Icon name="tabler:photo" size={24} />
  <span aria-hidden="true" class="line-clamp-3 text-sm text-muted-foreground">{name}</span>
</div>
