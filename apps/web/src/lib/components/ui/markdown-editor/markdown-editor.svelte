<script lang="ts">
	import "@milkdown/crepe/theme/common/style.css";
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

	// The selection bar and the block handle draw their icons by assigning HTML. The page
	// refuses a plain string there, so the one default policy accepts a single sanitized
	// svg and rejects every other assignment.
	function allowEditorIcons(): void {
		const trusted = window.trustedTypes;
		if (trusted === undefined || trusted.defaultPolicy != null) return;
		trusted.createPolicy("default", {
			createHTML(input) {
				const html = input.trim();
				const icon = html.startsWith("<svg") && html.endsWith("</svg>") && !html.toLowerCase().includes("<script");
				if (html === "" || icon) return html;
				throw new TypeError("This page does not accept that HTML.");
			},
		});
	}

	onMount(() => {
		let destroyed = false;
		let instance: Crepe | undefined;
		allowEditorIcons();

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
	class={cn("markdown-editor-host text-foreground w-full min-w-0 text-base", className)}
	{...restProps}
></div>

<style>
  /* Crepe's sheet pads the words by 120px a side and paints a white page. The old editor
     filled the card and used the page's own type, so the words run the width of the card.
     The caret, the selection bar and the slash menu read Crepe's color variables. Those
     stay on the page's own tokens, and the caret is not stretched with the paragraphs. */
  .markdown-editor-host :global(.milkdown) {
    width: 100%;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: inherit;
    --crepe-color-background: transparent;
    --crepe-color-on-background: var(--foreground);
    --crepe-color-surface: var(--popover);
    --crepe-color-surface-low: var(--muted);
    --crepe-color-on-surface: var(--popover-foreground);
    --crepe-color-on-surface-variant: var(--muted-foreground);
    --crepe-color-outline: var(--muted-foreground);
    --crepe-color-primary: var(--foreground);
    --crepe-color-secondary: var(--secondary);
    --crepe-color-on-secondary: var(--secondary-foreground);
    --crepe-color-inverse: var(--foreground);
    --crepe-color-on-inverse: var(--background);
    --crepe-color-inline-code: var(--foreground);
    --crepe-color-error: var(--destructive);
    --crepe-color-hover: var(--accent);
    --crepe-color-selected: var(--accent);
    --crepe-color-inline-area: var(--muted);
    --crepe-font-default: var(--font-sans);
    --crepe-font-title: var(--font-heading);
    --crepe-font-code: var(--font-mono);
    --crepe-shadow-1: 0 1px 2px rgb(0 0 0 / 0.24);
    --prosemirror-virtual-cursor-color: var(--foreground);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror) {
    width: 100%;
    max-width: none;
    padding: 0;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror-focused) {
    --prosemirror-virtual-cursor-color: var(--foreground);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > :not(.prosemirror-virtual-cursor)) {
    width: 100%;
    max-width: none;
  }
</style>
