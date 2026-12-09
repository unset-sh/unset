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
		onkeydown,
		...restProps
	}: HTMLAttributes<HTMLElement> & { id: string; ref?: HTMLElement | null; children: Snippet } = $props();

	const TABBABLE = 'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), [tabindex]:not([tabindex="-1"])';

	// The caller's onkeydown runs first and may take the key. Escape closes from anywhere inside, and Tab past either end
	// closes too, so focus goes back to the button and carries on from it; a popover leaves focus where it is otherwise,
	// with the panel still open behind it.
	function keep(event: KeyboardEvent & { currentTarget: EventTarget & HTMLElement }) {
		onkeydown?.(event);
		if (event.defaultPrevented) return;
		if (event.key === "Escape") return ref?.hidePopover();
		if (event.key !== "Tab" || ref === null) return;
		const tabbable = ref.querySelectorAll(TABBABLE);
		if (event.target !== tabbable[event.shiftKey ? 0 : tabbable.length - 1]) return;
		ref.hidePopover();
		// Shift+Tab stops on the button focus went back to instead of skipping past it.
		if (event.shiftKey) event.preventDefault();
	}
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
	onkeydown={keep}
>
	{@render children()}
</section>
