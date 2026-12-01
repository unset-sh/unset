<!--
  A generated avatar (ascii-framed-v1, @unset-sh/avatar), drawn inline from a DID: no request, crisp at any
  size. A person's is a circle, a community's a square, from the same build (the avatar design handoff, 4a to 4e and
  5d). Brand's `data-generated-avatar` recipe colours it, so it follows the theme with no script. Below 24px it draws
  the small field. It is decorative: the element around it carries the name.
-->
<script lang="ts">
  import { avatarFor, glyphsOf, type Shape, SMALL_BELOW } from "@unset-sh/avatar";

  let {
    did,
    size,
    shape = "circle",
    class: className,
  }: {
    did: string;
    /** The drawn size in pixels. A class may change the drawn size; `size` still picks the field and the corner. */
    size: number;
    shape?: Shape;
    class?: string;
  } = $props();

  const avatar = $derived(avatarFor(did, size < SMALL_BELOW));
  const glyphs = $derived(glyphsOf(avatar, shape));
  const corner = $derived(size < SMALL_BELOW ? "small" : size < 64 ? "medium" : "large");
</script>

<svg
  data-generated-avatar
  data-shape={shape}
  data-ink={avatar.ink}
  data-corner={shape === "square" ? corner : undefined}
  class={className}
  viewBox="0 0 100 100"
  width={size}
  height={size}
  aria-hidden="true"
>
  {#each glyphs as glyph, i (i)}
    <text
      x={glyph.x}
      y={glyph.y}
      dy=".35em"
      text-anchor="middle"
      font-size={glyph.size}
      transform={glyph.rotate === undefined ? undefined : `rotate(${glyph.rotate} ${glyph.x} ${glyph.y})`}
      data-part={glyph.part === "ink" ? undefined : glyph.part}>{glyph.ch}</text
    >
  {/each}
</svg>
