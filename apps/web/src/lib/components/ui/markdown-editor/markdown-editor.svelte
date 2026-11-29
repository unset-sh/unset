<script lang="ts">
	import "@milkdown/crepe/theme/common/style.css";
	import "@milkdown/crepe/theme/frame.css";
	import type { Crepe } from "@milkdown/crepe";
	import { cn, type WithElementRef } from "#lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";
	import { onMount } from "svelte";

	type MarkdownEditorProps = WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		value?: string;
		images?: readonly unknown[];
		placeholder?: string;
		readonly?: boolean;
	};

	let {
		ref = $bindable(null),
		value = $bindable(""),
		// Accepted so callers can pass the same props as MarkdownBody; the editor never reads it.
		images: _images,
		placeholder = "Write…",
		readonly = false,
		class: className,
		"data-slot": dataSlot = "markdown-editor",
		...restProps
	}: MarkdownEditorProps = $props();

	onMount(() => {
		let destroyed = false;
		let instance: Crepe | undefined;

		void (async () => {
			const root = ref;
			if (!root) return;

			const { Crepe } = await import("@milkdown/crepe");
			if (destroyed) return;

			const crepe = new Crepe({
				root,
				defaultValue: value,
				// Latex, ImageBlock, AI and TopBar stay off. Crepe's upload plugin can insert a
				// blob: URL on drop or paste, and the document parser refuses that destination.
				features: {
					[Crepe.Feature.Latex]: false,
					[Crepe.Feature.ImageBlock]: false,
					[Crepe.Feature.AI]: false,
					[Crepe.Feature.TopBar]: false,
				},
				featureConfigs: {
					[Crepe.Feature.Placeholder]: {
						text: placeholder,
						mode: "block",
					},
				},
			});

			crepe.on((listener) => {
				listener.markdownUpdated((_ctx, markdown) => {
					value = markdown;
				});
			});

			if (readonly) crepe.setReadonly(true);

			await crepe.create();

			if (destroyed) {
				await crepe.destroy();
				return;
			}
			instance = crepe;
		})();

		return () => {
			destroyed = true;
			const current = instance;
			instance = undefined;
			void current?.destroy();
		};
	});
</script>

<div
	bind:this={ref}
	data-slot={dataSlot}
	class={cn("cn-textarea min-h-48 w-full", className)}
	{...restProps}
></div>
