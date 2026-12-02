<!--
  One of brand's icons, drawn inline so it takes the text colour (`currentColor`) and follows the theme. The drawings
  are brand's pinned Tabler Icons (@unset-sh/brand icons/tabler/icons.json, MIT, licence in icons/tabler/LICENSE.md);
  this file only turns one into an <svg>. Another service's logo, on a link to it, is `simple:<name>`, brand's pinned
  Simple Icons drawing (icons/simple-icons/icons.json, CC0-1.0, licence in icons/simple-icons/LICENSE.md, in the same
  shape): brand's contract has it drawn filled in currentColor and unaltered, so it gets no stroke and
  data-icon-family="simple-icons", which no brand rule restyles. Adapted from brand's gallery
  (packages/brand/site/gallery/src/lib/components/icon/icon.svelte): the same names, sizes and attributes, with the
  drawing typed as icon.test.ts proves brand's data to be. Sizes follow brand's guidelines/brand.md "Components and
  icons": 16px inline, 20px action or status, 24px standalone, a 2-unit stroke. An icon is hidden from assistive
  technology; `label` adds its name as visually hidden text, for a control that has no other.
-->
<script lang="ts" module>
  import data from "@unset-sh/brand/icons/tabler/icons.json";
  import logos from "@unset-sh/brand/icons/simple-icons/icons.json";

  export type IconName =
    keyof typeof data.aliases | `tabler:${keyof typeof data.drawings}` | `simple:${keyof typeof logos.drawings}`;
</script>

<script lang="ts">
  import type { SVGAttributes } from "svelte/elements";

  let {
    name,
    size = 20,
    label,
    class: className,
    ...restProps
  }: Omit<SVGAttributes<SVGSVGElement>, "name" | "class"> & {
    name: IconName;
    size?: 16 | 20 | 24;
    label?: string;
    class?: string;
  } = $props();

  /** Each drawing is a list of ["path", { d }] pairs (icon.test.ts checks every one). */
  type Drawing = readonly (readonly ["path", { readonly d: string }])[];

  const logo = $derived(name.startsWith("simple:"));
  const iconName = $derived(
    logo
      ? name.slice("simple:".length)
      : name.startsWith("tabler:")
        ? name.slice("tabler:".length)
        : data.aliases[name as keyof typeof data.aliases],
  );
  const nodes = $derived(
    (logo
      ? logos.drawings[iconName as keyof typeof logos.drawings]
      : data.drawings[iconName as keyof typeof data.drawings]) as unknown as Drawing,
  );
  const filled = $derived(logo || iconName.endsWith("-filled"));
</script>

<svg
  {...restProps}
  class={className}
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill={filled ? "currentColor" : "none"}
  stroke={filled ? "none" : "currentColor"}
  stroke-width={filled ? 0 : 2}
  stroke-linecap="round"
  stroke-linejoin="round"
  data-icon-family={logo ? "simple-icons" : "tabler"}
  data-icon={iconName}
  aria-hidden="true"
  focusable="false"
>
  {#each nodes as node, index (index)}<path d={node[1].d} />{/each}
</svg>
{#if label !== undefined}<span class="sr-only">{label}</span>{/if}
