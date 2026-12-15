<!--
  A picture as brand's picture tile (data-picture). With `src` (library-image.ts drawingOf) its drawing goes after the
  icon as an <img> named by the description; without one, or once the drawing fails, the tile itself is the image, named by
  its description. With `crop`, only that window is drawn (cropped-image.svelte). Other attributes pass on.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import type { Crop } from "#lib/card-board/cards.ts";
  import CroppedImage from "../../image-library/cropped-image.svelte";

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

<div
  {...rest}
  data-picture
  class={["@container-size", rest.class]}
  role={drawn ? undefined : "img"}
  aria-label={drawn ? undefined : name}
>
  <Icon name="tabler:photo" />
  {#if drawn && src !== undefined}
    <CroppedImage {src} {name} {crop} onbroken={() => (failed = src)} />
  {/if}
</div>
