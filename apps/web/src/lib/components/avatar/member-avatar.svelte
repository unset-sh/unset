<!--
  A member's avatar in any frame: their generated avatar, and over it the picture they chose (routes/avatars). `avatar` is
  the chosen picture's CID, or null when none; left out, the picture is asked for in case there is one. The generated
  avatar shows while the picture loads, which needs no script. A drawn picture hides it, as a picture may be partly
  transparent. One that fails is asked for once more. One that
  fails again or that the viewer may not see leaves what a member without a picture has.
-->
<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { resolve } from "$app/paths";
  import { askAgainMs } from "../cards/picture-drawing.ts";
  import GeneratedAvatar from "./generated-avatar.svelte";

  let {
    did,
    size,
    avatar,
    class: className,
  }: { did: string; size: number; avatar?: string | null; class?: string } = $props();

  const src = $derived(resolve("/avatars/[did]", { did }) + (avatar ? `?v=${avatar}` : ""));

  /** Whether the picture at `src` was drawn, once that is known; an answer to an earlier `src` says nothing here. */
  let answer = $state.raw<{ src: string; drawn: boolean } | null>(null);
  const drawn = $derived(answer?.src === src ? answer.drawn : null);
  /** The address that failed, and whether it was asked for again. */
  let failed = $state.raw<{ src: string; again: boolean } | null>(null);
  $effect(() => {
    const last = failed;
    if (last === null || last.again) return;
    const timer = setTimeout(() => {
      failed = { ...last, again: true };
      if (answer?.src === last.src) answer = null;
    }, askAgainMs());
    return () => clearTimeout(timer);
  });

  /** Reads the outcome on the image's events, or at once if it ended before hydration. */
  const watch =
    (asked: string): Attachment<HTMLImageElement> =>
    (img) => {
      // A failed image is 0 wide, and routes/avatars' transparent answer for "no picture to show you" is 1.
      const read = () => {
        answer = { src: asked, drawn: img.naturalWidth > 1 };
        if (img.naturalWidth === 0 && failed?.src !== asked) failed = { src: asked, again: false };
      };
      if (img.complete) read();
      img.addEventListener("load", read);
      img.addEventListener("error", read);
      return () => {
        img.removeEventListener("load", read);
        img.removeEventListener("error", read);
      };
    };
</script>

{#if avatar === null || drawn === false}
  <GeneratedAvatar {did} {size} {...className === undefined ? {} : { class: className }} />
{:else}
  <span data-avatar class="relative flex shrink-0 rounded-[inherit] {className ?? ''}">
    <GeneratedAvatar {did} {size} class="{className ?? ''} {drawn ? 'invisible' : ''}" />
    {#key src}
      <img
        {src}
        alt=""
        class="pointer-events-none absolute inset-0 size-full rounded-[inherit] object-cover"
        {@attach watch(src)}
      />
    {/key}
  </span>
{/if}
