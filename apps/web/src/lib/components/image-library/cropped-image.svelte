<!--
  A library image drawn in its picture tile (brand's data-picture, which must be a size container: `@container-size`).
  With a crop, exactly that window shows, the largest box of its aspect the tile holds, centred, with the tile's
  ground beside it when the tile is another shape: a 2:1 window in a square tile is not cut to a square. It is drawn
  as an SVG whose viewBox is the window: attributes, not a style attribute the page's CSP would refuse, so the
  server's page is already cropped. Without one the picture covers the tile as brand's `object-fit: cover` does.
  The window's shape is its aspect, which is exact only when the window holds for the file's pixel size (crop.ts
  acceptedCrop); once the file loads in the browser a window that does not is dropped and the whole picture shows, as
  the lexicon asks. `onbroken` runs when the file fails, so the tile can show its placeholder.
-->
<script lang="ts">
  import type { Crop } from "#lib/card-board/cards.ts";
  import { acceptedCrop } from "#lib/image-library/crop.ts";
  import { onBroken } from "../profile/cards/picture-drawing.ts";

  let { src, name, crop, onbroken }: { src: string; name: string; crop: Crop | undefined; onbroken: () => void } =
    $props();

  /** The largest box of the window's shape inside a size container (cq units: the tile's own width and height). */
  const FIT: Record<Crop["aspect"], string> = {
    "1:1": "aspect-square w-[min(100cqw,100cqh)]",
    "2:1": "aspect-[2/1] w-[min(100cqw,200cqh)]",
    "1:2": "aspect-[1/2] w-[min(100cqw,50cqh)]",
  };

  /** The window, until the file shows it does not hold for its pixel size. */
  let held = $state(true);
  $effect(() => {
    if (crop === undefined) return;
    const shown = crop;
    const probe = new Image();
    probe.onload = () =>
      (held = acceptedCrop({ width: probe.naturalWidth, height: probe.naturalHeight }, shown) !== undefined);
    probe.onerror = () => onbroken();
    probe.src = src;
    return () => {
      probe.onload = probe.onerror = null;
    };
  });
</script>

{#if crop !== undefined && held}
  <!-- Wrapped: brand sizes a tile's direct svg child as its icon. -->
  <span class="absolute inset-0">
    <svg
      role="img"
      aria-label={name}
      class="absolute top-1/2 left-1/2 max-w-none -translate-1/2 {FIT[crop.aspect]}"
      viewBox="{crop.x} {crop.y} {crop.width} {crop.height}"
      preserveAspectRatio="none"
    >
      <image href={src} width="10000" height="10000" preserveAspectRatio="none" />
    </svg>
  </span>
{:else}
  <img {src} alt={name} loading="lazy" decoding="async" {@attach onBroken(onbroken)} />
{/if}
