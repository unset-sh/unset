<!--
  A library image drawn in its picture tile (brand's data-picture, a `@container-size`). With a crop, that window covers
  the tile; it is an SVG whose viewBox is the window, since the CSP refuses a style attribute. Without one the picture
  covers the tile. A window that does not hold for the file's pixel size (crop.ts acceptedCrop) is dropped once the file
  loads. An empty `name` draws it as decoration. `onbroken` runs when the file fails, and the page is told, which may
  ask why (pictures-sign-in.ts).
-->
<script lang="ts">
  import type { Crop } from "#lib/card-board/cards.ts";
  import { acceptedCrop } from "#lib/image-library/crop.ts";
  import { onBroken } from "#lib/components/cards/picture-drawing.ts";
  import { picturesSignIn } from "#lib/image-library/pictures-sign-in.ts";

  let { src, name, crop, onbroken }: { src: string; name: string; crop: Crop | undefined; onbroken: () => void } =
    $props();

  const signIn = picturesSignIn();
  const broken = () => {
    signIn?.failed(src);
    onbroken();
  };

  /** The smallest box of the window's shape that covers a size container (cq units: the tile's own width and height). */
  const FIT: Record<Crop["aspect"], string> = {
    "1:1": "aspect-square w-[max(100cqw,100cqh)]",
    "2:1": "aspect-[2/1] w-[max(100cqw,200cqh)]",
    "1:2": "aspect-[1/2] w-[max(100cqw,50cqh)]",
  };

  /** The window, until the file shows it does not hold for its pixel size. */
  let held = $state(true);
  $effect(() => {
    if (crop === undefined) return;
    const shown = crop;
    const probe = new Image();
    probe.onload = () =>
      (held = acceptedCrop({ width: probe.naturalWidth, height: probe.naturalHeight }, shown) !== undefined);
    probe.onerror = broken;
    probe.src = src;
    return () => {
      probe.onload = probe.onerror = null;
    };
  });
</script>

{#if crop !== undefined && held}
  <!-- Wrapped: brand sizes a tile's direct svg child as its icon. -->
  <span class="absolute inset-0 overflow-hidden">
    <svg
      role={name === "" ? undefined : "img"}
      aria-label={name === "" ? undefined : name}
      aria-hidden={name === "" || undefined}
      class="absolute top-1/2 left-1/2 max-w-none -translate-1/2 {FIT[crop.aspect]}"
      viewBox="{crop.x} {crop.y} {crop.width} {crop.height}"
      preserveAspectRatio="none"
    >
      <image href={src} width="10000" height="10000" preserveAspectRatio="none" />
    </svg>
  </span>
{:else}
  <img {src} alt={name} loading="lazy" decoding="async" {@attach onBroken(broken)} />
{/if}
