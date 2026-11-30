<!-- Tabler Icons 3.52.0, copied from the pinned official node data. See TABLER-LICENSE.md. -->
<script lang="ts" module>
 import data from '$brand-icons/icons.json';
 export type IconName = keyof typeof data.aliases | `tabler:${keyof typeof data.drawings}`;
 export type IconSize = 'inline' | 'action' | 'feedback' | 'standalone';
</script>
<script lang="ts">
 import type { SVGAttributes } from 'svelte/elements';
 let { name, size = 'action', label, class: className, ...restProps }: Omit<SVGAttributes<SVGSVGElement>, 'name' | 'class'> & {
  name: IconName; size?: IconSize; label?: string; class?: string;
 } = $props();
 const iconName = $derived(name.startsWith('tabler:') ? name.slice(7) : data.aliases[name as keyof typeof data.aliases]);
 const nodes = $derived(data.drawings[iconName as keyof typeof data.drawings]);
 const filled = $derived(iconName.endsWith('-filled'));
</script>
<svg {...restProps} class={className} viewBox="0 0 24 24" data-icon-size={size} data-icon-family="tabler" data-icon={iconName}
 data-filled={filled ? '' : undefined} fill={filled ? 'currentColor' : 'none'} stroke={filled ? 'none' : 'currentColor'}
 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
 {#each nodes as node, index (index)}<path {...node[1]}/>{/each}
</svg>
{#if label !== undefined}<span class="sr-only">{label}</span>{/if}

<style>
 /* Base layer so a component utility such as size-4 still wins. */
 @layer base {
  :global([data-icon-family='tabler']) {
   width: var(--icon-action);
   height: var(--icon-action);
   stroke-width: var(--icon-stroke-width);
  }
  :global([data-icon-size='inline']) {
   width: var(--icon-inline);
   height: var(--icon-inline);
  }
  :global([data-icon-size='feedback']) {
   width: var(--icon-feedback);
   height: var(--icon-feedback);
  }
  :global([data-icon-size='standalone']) {
   width: var(--icon-standalone);
   height: var(--icon-standalone);
  }
  :global([data-icon-family='tabler'][data-filled]) {
   stroke-width: 0;
  }
 }
</style>
