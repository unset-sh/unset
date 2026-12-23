<!--
  A generated avatar (ascii-framed-v1, @unset-sh/avatar) drawn inline from a DID, with no request. It holds the circle and
  square drawings, and brand's `data-generated-avatar` recipe shows the one matching its container and colours it.
  Below 24px it draws the small field. Decorative: the element around it carries the name. Fixed attributes come first, the
  order a browser gives an element it makes itself, so one drawn later reads the same as one the server sent.
-->
<script lang="ts">
  import { avatarFor, glyphsOf, type Shape, SMALL_BELOW } from "@unset-sh/avatar";

  let {
    did,
    size,
    class: className,
  }: {
    did: string;
    /** The drawn size in pixels. A class may change the drawn size; `size` still picks the field and the corner. */
    size: number;
    class?: string;
  } = $props();

  const avatar = $derived(avatarFor(did, size < SMALL_BELOW));
  const shapes: Shape[] = ["square", "circle"];
  const corner = $derived(size < SMALL_BELOW ? "small" : size < 64 ? "medium" : "large");
</script>

<svg
  data-generated-avatar
  viewBox="0 0 100 100"
  aria-hidden="true"
  data-ink={avatar.ink}
  data-corner={corner}
  class={className}
  width={size}
  height={size}
>
  {#each shapes as shape (shape)}
    <g data-variant={shape}>
      {#each glyphsOf(avatar, shape) as glyph, i (i)}
        <text
          dy=".35em"
          text-anchor="middle"
          x={glyph.x}
          y={glyph.y}
          font-size={glyph.size}
          transform={glyph.rotate === undefined ? undefined : `rotate(${glyph.rotate} ${glyph.x} ${glyph.y})`}
          data-part={glyph.part === "ink" ? undefined : glyph.part}>{glyph.ch}</text
        >
      {/each}
    </g>
  {/each}
</svg>
