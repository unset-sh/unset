<script lang="ts">
	// Crepe is Milkdown's editor. This component turns features on or off and
	// reads markdown back. It does not rebuild toolbar, tables, or math.
	import { onMount } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";
	import type { Crepe } from "@milkdown/crepe";
	import { cn, type WithElementRef } from "#lib/utils.js";
	import "@milkdown/crepe/theme/common/style.css";
	import "@milkdown/crepe/theme/frame.css";

	let {
		ref = $bindable(null),
		value = $bindable(""),
		placeholder = "Write…",
		readonly = false,
		class: className,
		"data-slot": dataSlot = "markdown-editor",
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		value?: string;
		placeholder?: string;
		readonly?: boolean;
	} = $props();

	let host = $state<HTMLDivElement | null>(null);

	onMount(() => {
		const node = host;
		if (node === null) return;
		let stopped = false;
		let editor: Crepe | undefined;
		void (async () => {
			const { Crepe: Editor } = await import("@milkdown/crepe");
			if (stopped) return;
			const instance = new Editor({
				root: node,
				defaultValue: value,
				features: {
					[Editor.Feature.Latex]: false,
					[Editor.Feature.ImageBlock]: false,
					[Editor.Feature.AI]: false,
					[Editor.Feature.TopBar]: false,
				},
				featureConfigs: {
					[Editor.Feature.Placeholder]: { text: placeholder, mode: "block" },
				},
			});
			instance.on((listener) => {
				listener.markdownUpdated((_ctx, markdown) => {
					value = markdown;
				});
			});
			if (readonly) instance.setReadonly(true);
			await instance.create();
			if (stopped) {
				await instance.destroy();
				return;
			}
			editor = instance;
		})();
		return () => {
			stopped = true;
			void editor?.destroy();
		};
	});
</script>

<div
	bind:this={host}
	bind:this={ref}
	data-slot={dataSlot}
	class={cn("cn-textarea min-h-48 w-full", className)}
	{...restProps}
></div>
