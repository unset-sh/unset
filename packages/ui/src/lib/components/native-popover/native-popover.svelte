<!--
  The one popover that opens with no script (Alex, 2026-12-07), for visitors who run none, such as on Tor. Bits UI's
  Popover is driven by script, so this is the HTML popover attribute in "auto" state instead: a button with
  popovertarget={id} toggles it, Escape and a click outside close it, and closing returns focus to that button
  (https://html.spec.whatwg.org/multipage/popover.html). It looks like shadcn-svelte's PopoverContent. Place it with
  `class`, through CSS anchor positioning ([position-anchor:--name] [position-area:bottom]) or fixed offsets.
-->
<script lang="ts">
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";
	import { cn } from "#lib/utils.js";

	let {
		id,
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: HTMLAttributes<HTMLElement> & { id: string; ref?: HTMLElement | null; children: Snippet } = $props();
</script>

<section
	bind:this={ref}
	{id}
	popover="auto"
	data-slot="native-popover"
	class={cn(
		"bg-popover text-popover-foreground ring-foreground/10 m-0 flex-col gap-4 rounded-xl p-4 text-sm shadow-md ring-1 open:flex",
		className
	)}
	{...restProps}
>
	{@render children()}
</section>
