<!--
  A picture the page cannot draw yet: the API sends a picture's library reference and description, and no address to
  load it from. It stands in as brand's picture tile (data-picture: the sunken surface and the photo icon), named by
  its description, so a screen reader hears what the picture shows. Other attributes (data-article-cover) pass on.
-->
<script lang="ts">
  import { Icon } from "#lib/components/icon/index.js";

  import type { HTMLAttributes } from "svelte/elements";

  let { alt, ...rest }: { alt: string } & HTMLAttributes<HTMLDivElement> = $props();

  const name = $derived(alt.trim() === "" ? "Picture without a description" : alt);
</script>

<div {...rest} data-picture role="img" aria-label={name}>
  <Icon name="tabler:photo" />
</div>
