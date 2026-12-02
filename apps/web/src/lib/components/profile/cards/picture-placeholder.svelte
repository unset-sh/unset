<!--
  A picture as brand's picture tile (data-picture: the sunken surface and the photo icon). With `src` (a library image's
  address, library-image.ts drawingOf) its drawing goes after the icon as an <img> named by the description, which
  brand lays over the tile; until it loads the tile shows through. Without one, or once the drawing fails (a 404 or
  503 from the image route), there is no <img> and the tile itself is the image, named by its description, so a screen
  reader hears what the picture shows either way. With `crop`, only that window of it is drawn (crop.ts showCrop).
  Other attributes (data-article-cover) pass on.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import type { Crop } from "#lib/card-board/cards.ts";
  import { showCrop } from "#lib/image-library/crop.ts";
  import { onBroken } from "./picture-drawing.ts";

  import type { HTMLAttributes } from "svelte/elements";

  let {
    alt,
    src,
    crop,
    label = "Picture",
    ...rest
  }: {
    alt: string;
    src?: string | undefined;
    /** The window this use shows, or undefined for the whole picture. */
    crop?: Crop | undefined;
    /** What the picture is to its item, for the name of one without a description. */
    label?: string;
  } & HTMLAttributes<HTMLDivElement> = $props();

  const name = $derived(alt.trim() === "" ? `${label} without a description` : alt);
  /** The address whose drawing failed: the tile shows its placeholder until it is given another. */
  let failed = $state<string | undefined>(undefined);
  const drawn = $derived(src !== undefined && src !== failed);
</script>

<div {...rest} data-picture role={drawn ? undefined : "img"} aria-label={drawn ? undefined : name}>
  <Icon name="tabler:photo" />
  {#if drawn}
    <img
      {src}
      alt={name}
      loading="lazy"
      decoding="async"
      {@attach onBroken(() => (failed = src))}
      {@attach showCrop(crop)}
    />
  {/if}
</div>
