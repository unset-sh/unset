<!--
  shadcn-svelte's RadioGroup on native radio inputs (Alex, 2026-12-07), so a form can be filled in with no script,
  such as on Tor. Bits UI's RadioGroup is buttons driven by script. The group hands its name, value, required and
  disabled to each NativeRadioGroupItem; the browser keeps one checked and posts it with the form. Same props as the
  shadcn-svelte RadioGroup.
-->
<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";
	import { cn, type WithElementRef } from "#lib/utils.js";
	import { setRadioGroup } from "./context.js";

	let {
		ref = $bindable(null),
		class: className,
		value = $bindable(""),
		name,
		required = false,
		disabled = false,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>, HTMLDivElement> & {
		value?: string;
		name?: string;
		required?: boolean;
		disabled?: boolean;
	} = $props();

	setRadioGroup({
		get name() {
			return name;
		},
		get required() {
			return required;
		},
		get disabled() {
			return disabled;
		},
		get value() {
			return value;
		},
		set value(next) {
			value = next;
		},
	});
</script>

<div
	bind:this={ref}
	role="radiogroup"
	aria-required={required}
	data-slot="radio-group"
	class={cn("cn-radio-group w-full", className)}
	{...restProps}
>
	{@render children?.()}
</div>
