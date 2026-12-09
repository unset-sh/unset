<!--
  A member's avatar in any frame: the picture they chose (routes/avatars), else their generated avatar. `avatar` is the
  chosen picture's CID, or null when none; left out, the picture is laid over the generated avatar, so it needs no script.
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
