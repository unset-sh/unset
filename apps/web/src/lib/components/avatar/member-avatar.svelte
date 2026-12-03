<!--
  A member's avatar in any frame: the picture they chose (routes/avatars), else their generated avatar. The frame's
  shape crops the picture (rounded-[inherit]), so one picture fills a round frame and a square one alike, as both
  generated drawings do. `avatar` is the chosen picture's CID when the page knows it, null when it knows there is
  none; left out (the top bar, which knows only the DID), the current picture is laid over the generated avatar, and a
  member with none gets a transparent pixel, so it needs no script. The element around it carries the name.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import GeneratedAvatar from "./generated-avatar.svelte";

  let {
    did,
    size,
    avatar,
    class: className,
  }: { did: string; size: number; avatar?: string | null; class?: string } = $props();

  const src = $derived(resolve("/avatars/[did]", { did }));
</script>

{#if avatar}
  <img
    src="{src}?v={avatar}"
    alt=""
    width={size}
    height={size}
    class="shrink-0 rounded-[inherit] object-cover {className ?? ''}"
  />
{:else}
  <GeneratedAvatar {did} {size} {...className === undefined ? {} : { class: className }} />
  {#if avatar === undefined}
    <img {src} alt="" class="pointer-events-none absolute inset-0 size-full rounded-[inherit] object-cover" />
  {/if}
{/if}
