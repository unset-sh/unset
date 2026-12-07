<script lang="ts">
	import type { HTMLInputAttributes } from "svelte/elements";
	import IconPlaceholder from "#lib/components/icon-placeholder/icon-placeholder.svelte";
	import { cn, type WithElementRef } from "#lib/utils.js";
	import { getRadioGroup } from "./context.js";

	let {
		ref = $bindable(null),
		class: className,
		value,
		disabled = false,
		...restProps
	}: WithElementRef<Omit<HTMLInputAttributes, "type" | "value" | "name" | "checked">, HTMLInputElement> & {
		value: string;
	} = $props();

	const group = getRadioGroup();
</script>

<span data-slot="native-radio-group-item" class="relative inline-grid shrink-0 place-items-center">
	<input
		bind:this={ref}
		type="radio"
		{...restProps}
		data-slot="radio-group-item"
		class={cn(
			"cn-radio-group-item group/radio-group-item peer relative col-start-1 row-start-1 m-0 aspect-square shrink-0 cursor-pointer appearance-none border outline-none disabled:cursor-not-allowed disabled:opacity-50 checked:border-primary checked:bg-primary checked:text-primary-foreground dark:checked:bg-primary",
			className
		)}
		name={group.name}
		{value}
		checked={group.value === value}
		required={group.required}
		disabled={group.disabled || disabled}
		onchange={() => (group.value = value)}
	/>
	<span
		data-slot="radio-group-indicator"
		aria-hidden="true"
		class="cn-radio-group-indicator pointer-events-none invisible col-start-1 row-start-1 peer-checked:visible"
	>
		<IconPlaceholder
			lucide="CircleIcon"
			tabler="IconCircle"
			hugeicons="CircleIcon"
			phosphor="CircleIcon"
			remixicon="RiCircleLine"
			class="cn-radio-group-indicator-icon"
		/>
	</span>
</span>
