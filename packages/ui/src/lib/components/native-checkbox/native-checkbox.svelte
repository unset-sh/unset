<!--
  shadcn-svelte's Checkbox on a native input (Alex, 2026-12-07), so a form can be filled in with no script, such as
  on Tor. Bits UI's Checkbox is a button driven by script. The input draws the box with brand's .cn-checkbox styles and
  the :checked and :indeterminate states in place of data-checked; the check icon sits over it. Same props as the
  shadcn-svelte Checkbox, plus the input's own (name, value, required).
-->
<script lang="ts">
	import type { HTMLInputAttributes } from "svelte/elements";
	import IconPlaceholder from "#lib/components/icon-placeholder/icon-placeholder.svelte";
	import { cn, type WithElementRef } from "#lib/utils.js";

	let {
		ref = $bindable(null),
		checked = $bindable(false),
		indeterminate = $bindable(false),
		class: className,
		...restProps
	}: WithElementRef<Omit<HTMLInputAttributes, "type" | "checked" | "indeterminate">, HTMLInputElement> & {
		checked?: boolean;
		indeterminate?: boolean;
	} = $props();
</script>

<span data-slot="native-checkbox" class="relative inline-grid shrink-0 place-items-center">
	<input
		bind:this={ref}
		type="checkbox"
		{...restProps}
		data-slot="checkbox"
		class={cn(
			"cn-checkbox peer relative col-start-1 row-start-1 m-0 shrink-0 cursor-pointer appearance-none outline-none disabled:cursor-not-allowed disabled:opacity-50 checked:border-primary checked:bg-primary checked:text-primary-foreground indeterminate:border-primary indeterminate:bg-primary dark:checked:bg-primary dark:indeterminate:bg-primary",
			className
		)}
		bind:checked
		bind:indeterminate
	/>
	<span
		data-slot="checkbox-indicator"
		aria-hidden="true"
		class="cn-checkbox-indicator text-primary-foreground pointer-events-none relative invisible col-start-1 row-start-1 grid place-content-center peer-checked:visible"
	>
		<IconPlaceholder
			lucide="CheckIcon"
			tabler="IconCheck"
			hugeicons="Tick02Icon"
			phosphor="CheckIcon"
			remixicon="RiCheckLine"
		/>
	</span>
	<span
		data-slot="checkbox-indicator"
		aria-hidden="true"
		class="cn-checkbox-indicator text-primary-foreground pointer-events-none relative invisible col-start-1 row-start-1 grid place-content-center peer-[:indeterminate:not(:checked)]:visible"
	>
		<IconPlaceholder
			lucide="MinusIcon"
			tabler="IconMinus"
			hugeicons="MinusSignIcon"
			phosphor="MinusIcon"
			remixicon="RiSubtractLine"
		/>
	</span>
</span>
