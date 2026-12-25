<!--
  A picture as brand's picture tile (data-picture). With `src` (library-image.ts drawingOf) its drawing goes after the
  icon as an <img> named by the description; without one, or once the drawing fails, the tile itself is the image, named by
  its description. With `crop`, only that window is drawn (cropped-image.svelte). Other attributes pass on.
  A card's `labels` meet the viewer's choices (page data `sensitivePictures`, sensitive.ts): a hidden picture is a tile
  saying so, with no drawing; a blurred one is drawn unnamed under a veil, its name read only once shown. The veil's
  Show turns a checkbox on, so it opens with or without JavaScript (brand's data-sensitive rules); Hide turns it off,
  and so does another picture in the same tile.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { buttonVariants } from "@unset-sh/ui/components/ui/button/index.js";
  import type { Crop } from "#lib/card-board/cards.ts";
  import {
    SENSITIVE_DEFAULT,
    type SelfLabel,
    type SensitivePictures,
    verdictOf,
  } from "#lib/image-library/sensitive.ts";
  import { picturesSignIn } from "#lib/image-library/pictures-sign-in.ts";
  import { askAgainMs } from "./picture-drawing.ts";
  import CroppedImage from "../../image-library/cropped-image.svelte";

  import type { HTMLAttributes } from "svelte/elements";

  let {
    alt,
    src,
    crop,
    labels,
    label = "Picture",
    ...rest
  }: {
    alt: string;
    src?: string | undefined;
    /** The window this use shows, or undefined for the whole picture. */
    crop?: Crop | undefined;
    /** The self-labels of the card the picture is on. */
    labels?: readonly SelfLabel[] | undefined;
    /** What the picture is to its item, for the name of one without a description. */
    label?: string;
  } & HTMLAttributes<HTMLDivElement> = $props();

  const id = $props.id();
  const name = $derived(alt.trim() === "" ? `${label} without a description` : alt);
  /** The address whose drawing failed, and how often: the tile shows its placeholder, and asks for it once more. */
  let failed = $state.raw<{ src: string; times: number; asking: boolean } | undefined>(undefined);
  const drawn = $derived(src !== undefined && (src !== failed?.src || failed.asking));
  const broke = (at: string) => (failed = { src: at, times: failed?.src === at ? failed.times + 1 : 1, asking: false });
  const signIn = picturesSignIn();
  $effect(() => {
    const last = failed;
    // Until they sign in again, asking once more finds the same.
    if (last === undefined || last.asking || last.times > 1 || signIn?.needed) return;
    const timer = setTimeout(() => (failed = { ...last, asking: true }), askAgainMs());
    return () => clearTimeout(timer);
  });
  const verdict = $derived(
    labels === undefined || labels.length === 0
      ? verdictOf(undefined, SENSITIVE_DEFAULT)
      : verdictOf(
          labels,
          (page.data as { sensitivePictures?: SensitivePictures }).sensitivePictures ?? SENSITIVE_DEFAULT,
        ),
  );
  const marked = $derived(verdict.show === "show" ? "" : verdict.names.join(", "));
</script>

{#if verdict.show === "hide"}
  <div {...rest} data-picture class={["@container-size", rest.class]} role="img" aria-label="Hidden picture: {marked}">
    <Icon name="tabler:eye-off" />
    <span data-caption aria-hidden="true"><span>Hidden picture</span></span>
  </div>
{:else}
  <div
    {...rest}
    data-picture
    data-sensitive={verdict.show === "blur" || undefined}
    class={["@container-size", rest.class]}
    role={drawn || verdict.show === "blur" ? undefined : "img"}
    aria-label={drawn || verdict.show === "blur" ? undefined : name}
  >
    {#if verdict.show === "blur"}
      {#key src}
        <input id="{id}-show" type="checkbox" data-reveal class="sr-only" aria-label="Show picture marked {marked}" />
      {/key}
    {/if}
    <Icon name="tabler:photo" />
    {#if drawn && src !== undefined}
      <CroppedImage {src} name={verdict.show === "blur" ? "" : name} {crop} onbroken={() => broke(src)} />
    {/if}
    {#if verdict.show === "blur"}
      <span data-shown-name class="sr-only">{name}</span>
    {/if}
    {#if verdict.show === "blur"}
      <label for="{id}-show" data-veil aria-hidden="true">
        <Icon name="tabler:eye-off" />
        <span data-veil-name>{marked}</span>
        <span class={buttonVariants({ variant: "secondary", size: "sm" })} data-show>Show</span>
      </label>
      <label for="{id}-show" data-unveil aria-hidden="true" class={buttonVariants({ variant: "secondary", size: "xs" })}
        >Hide</label
      >
    {/if}
  </div>
{/if}
