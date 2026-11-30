<script lang="ts">
	import "@milkdown/crepe/theme/common/style.css";
	import type { Crepe } from "@milkdown/crepe";
	import * as ContextMenu from "#lib/components/ui/context-menu/index.js";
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
	/** Keeps the slash menu inside the viewport: cap its height, then slide it back in. */
	function holdMenuInView(root: HTMLElement): () => void {
		let holding = false;
		const hold = () => {
			if (holding) return;
			const menu = root.querySelector<HTMLElement>(".milkdown-slash-menu");
			if (menu === null || menu.dataset.show === "false") return;
			const margin = 8;
			const limit = window.innerHeight - margin * 2;
			holding = true;
			menu.style.maxHeight = `${limit}px`;
			const box = menu.getBoundingClientRect();
			const top = Number.parseFloat(menu.style.top || "0");
			if (box.top < margin) menu.style.top = `${top + (margin - box.top)}px`;
			else if (box.bottom > window.innerHeight - margin) {
				menu.style.top = `${top - (box.bottom - (window.innerHeight - margin))}px`;
			}
			holding = false;
		};
		const observer = new MutationObserver(hold);
		observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["style", "data-show"] });
		return () => observer.disconnect();
	}

	/** Hover highlights a block. A drag of that block moves it; a click still places the caret. */
	function dragBlocks(crepe: Crepe, root: HTMLElement): () => void {
		type BlockNode = { nodeSize: number };
		type Editor = {
			dom: HTMLElement;
			posAtDOM: (node: Node, offset: number) => number;
			state: {
				doc: {
					resolve: (pos: number) => {
						depth: number;
						before: (depth: number) => number;
						after: (depth: number) => number;
						node: (depth: number) => BlockNode;
					};
				};
				tr: {
					delete: (from: number, to: number) => {
						mapping: { map: (pos: number) => number };
						insert: (pos: number, node: BlockNode) => unknown;
					};
				};
			};
			dispatch: (tr: unknown) => void;
		};
		let origin: { x: number; y: number; block: HTMLElement } | null = null;
		let dragging = false;
		let hold = 0;

		const prose = () => root.querySelector<HTMLElement>(".ProseMirror");
		const blockOf = (node: EventTarget | null) => {
			const editor = prose();
			if (editor === null || !(node instanceof Element)) return null;
			const block = node.closest(".ProseMirror > *");
			return block instanceof HTMLElement && block.parentElement === editor ? block : null;
		};
		const clearMarks = () => {
			for (const block of root.querySelectorAll<HTMLElement>("[data-drag-over], [data-dragging]")) {
				delete block.dataset.dragOver;
				delete block.dataset.dragging;
			}
		};
		const editor = (): Editor | null => {
			let view: Editor | null = null;
			crepe.editor.action((ctx) => {
				view = ctx.get("editorView") as Editor;
			});
			return view;
		};
		const rangeOf = (view: Editor, block: HTMLElement) => {
			try {
				const resolved = view.state.doc.resolve(view.posAtDOM(block, 0));
				if (resolved.depth < 1) return null;
				return { from: resolved.before(1), to: resolved.after(1), node: resolved.node(1) };
			} catch {
				return null;
			}
		};

		const onDown = (event: PointerEvent) => {
			if (event.button !== 0 || event.shiftKey) return;
			if (event.target instanceof Element && event.target.closest(".milkdown-block-handle, .milkdown-slash-menu, .milkdown-toolbar")) return;
			const block = blockOf(event.target);
			if (block === null) return;
			origin = { x: event.clientX, y: event.clientY, block };
			dragging = false;
			window.clearTimeout(hold);
			hold = window.setTimeout(() => {
				if (origin === null) return;
				dragging = true;
				origin.block.dataset.dragging = "true";
			}, 220);
		};
		const onMove = (event: PointerEvent) => {
			if (origin === null) return;
			if (!dragging) {
				const distance = (event.clientX - origin.x) ** 2 + (event.clientY - origin.y) ** 2;
				if (distance > 36) {
					window.clearTimeout(hold);
					origin = null;
				}
				return;
			}
			clearMarks();
			origin.block.dataset.dragging = "true";
			const target = document
				.elementsFromPoint(event.clientX, event.clientY)
				.map((hit) => blockOf(hit))
				.find((block) => block !== null && block !== origin?.block);
			if (target == null) return;
			const box = target.getBoundingClientRect();
			target.dataset.dragOver = event.clientY < box.top + box.height / 2 ? "before" : "after";
		};
		const onUp = (event: PointerEvent) => {
			window.clearTimeout(hold);
			if (event.button === 2 && event.target instanceof Element && event.target.closest(".milkdown-block-handle .operation-item")) {
				event.preventDefault();
				event.stopPropagation();
			}
			const started = origin;
			const moved = dragging;
			origin = null;
			dragging = false;
			const mark = root.querySelector<HTMLElement>("[data-drag-over]");
			const place = mark?.dataset.dragOver === "after" ? "after" : "before";
			clearMarks();
			if (!moved || started === null || mark === null) return;
			const view = editor();
			if (view === null) return;
			const source = rangeOf(view, started.block);
			const dest = rangeOf(view, mark);
			if (source === null || dest === null) return;
			const insertAt = place === "before" ? dest.from : dest.to;
			if (insertAt >= source.from && insertAt <= source.to) return;
			const removed = view.state.tr.delete(source.from, source.to);
			view.dispatch(removed.insert(removed.mapping.map(insertAt), source.node));
			event.preventDefault();
		};

		const onDragStart = (event: DragEvent) => {
			if (event.target instanceof Element && event.target.closest(".milkdown-block-handle")) event.preventDefault();
		};
		root.addEventListener("pointerdown", onDown, true);
		root.addEventListener("dragstart", onDragStart, true);
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp, true);
		return () => {
			root.removeEventListener("pointerdown", onDown, true);
			root.removeEventListener("dragstart", onDragStart, true);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp, true);
		};
	}

	type Command =
		| "paragraph"
		| "h1"
		| "h2"
		| "h3"
		| "h4"
		| "h5"
		| "h6"
		| "quote"
		| "divider"
		| "bullet"
		| "ordered"
		| "task"
		| "code"
		| "table";

	const commandGroups: { label: string; items: { id: Command; label: string }[] }[] = [
		{
			label: "Text",
			items: [
				{ id: "paragraph", label: "Text" },
				{ id: "h1", label: "Heading 1" },
				{ id: "h2", label: "Heading 2" },
				{ id: "h3", label: "Heading 3" },
				{ id: "h4", label: "Heading 4" },
				{ id: "h5", label: "Heading 5" },
				{ id: "h6", label: "Heading 6" },
				{ id: "quote", label: "Quote" },
				{ id: "divider", label: "Divider" },
			],
		},
		{
			label: "List",
			items: [
				{ id: "bullet", label: "Bullet list" },
				{ id: "ordered", label: "Ordered list" },
				{ id: "task", label: "Task list" },
			],
		},
		{
			label: "Advanced",
			items: [
				{ id: "code", label: "Code" },
				{ id: "table", label: "Table" },
			],
		},
	];

	let live: Crepe | undefined;
	let line: HTMLElement | null = null;
	let commandsOpen = $state(false);

	function blockOf(root: HTMLElement, node: EventTarget | null): HTMLElement | null {
		const editor = root.querySelector(".ProseMirror");
		if (editor === null || !(node instanceof Element)) return null;
		const block = node.closest(".ProseMirror > *");
		return block instanceof HTMLElement && block.parentElement === editor ? block : null;
	}

	function rememberLine(event: MouseEvent) {
		const root = ref;
		const block = root === null ? null : blockOf(root, event.target);
		if (readonly || block === null) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		commandsOpen = false;
		line = block;
	}

	function editLine(command: Command | "add"): boolean {
		const crepe = live;
		const block = line;
		if (crepe === undefined || block === null) return false;
		type DocNode = { type: { name: string }; content: unknown; textContent: string };
		type NodeType = { create: (attrs?: Record<string, unknown> | null, content?: unknown) => DocNode };
		type Transaction = {
			doc: { resolve: (pos: number) => unknown };
			insert: (pos: number, node: unknown) => Transaction;
			replaceWith: (from: number, to: number, node: unknown) => Transaction;
			setSelection: (selection: unknown) => Transaction;
			scrollIntoView: () => Transaction;
		};
		type View = {
			focus: () => void;
			posAtDOM: (node: Node, offset: number) => number;
			nodeDOM: (pos: number) => Node | null;
			dispatch: (tr: Transaction) => void;
			state: {
				schema: { nodes: Record<string, NodeType | undefined>; text: (text: string) => unknown };
				doc: {
					resolve: (pos: number) => {
						depth: number;
						before: (depth: number) => number;
						after: (depth: number) => number;
						node: (depth: number) => DocNode;
					};
				};
				tr: Transaction;
				selection: { constructor: { near: (pos: unknown) => unknown } };
			};
		};
		let added = false;
		crepe.editor.action((ctx) => {
			const view = ctx.get("editorView") as View;
			let place: { from: number; to: number; node: DocNode } | null = null;
			try {
				const resolved = view.state.doc.resolve(view.posAtDOM(block, 0));
				if (resolved.depth >= 1) place = { from: resolved.before(1), to: resolved.after(1), node: resolved.node(1) };
			} catch {
				place = null;
			}
			if (place === null) return;
			const nodes = view.state.schema.nodes;
			const textOf = (node: DocNode) => (node.textContent === "" ? null : view.state.schema.text(node.textContent));
			const inlineOf = (node: DocNode) =>
				node.type.name === "paragraph" || node.type.name === "heading" || node.type.name === "code_block"
					? node.content
					: textOf(node);
			const paragraphOf = (node: DocNode) => {
				const paragraph = nodes.paragraph;
				if (paragraph === undefined) return null;
				return node.type.name === "paragraph" ? node : paragraph.create(null, textOf(node));
			};
			const swap = (next: DocNode) => {
				view.dispatch(view.state.tr.replaceWith(place.from, place.to, next).scrollIntoView());
				view.focus();
			};
			if (command === "add") {
				const paragraph = nodes.paragraph;
				if (paragraph === undefined) return;
				const tr = view.state.tr.insert(place.to, paragraph.create());
				view.dispatch(tr.setSelection(view.state.selection.constructor.near(tr.doc.resolve(place.to))).scrollIntoView());
				view.focus();
				const next = block.nextElementSibling;
				if (next instanceof HTMLElement) line = next;
				added = true;
				return;
			}
			if (command === "paragraph" || command === "h1" || command === "h2" || command === "h3" || command === "h4" || command === "h5" || command === "h6") {
				const type = command === "paragraph" ? nodes.paragraph : nodes.heading;
				if (type === undefined) return;
				const level = command === "paragraph" ? null : { level: Number(command.slice(1)) };
				swap(type.create(level, inlineOf(place.node)));
				return;
			}
			if (command === "quote") {
				const quote = nodes.blockquote;
				const inner = paragraphOf(place.node);
				if (quote === undefined || inner === null) return;
				swap(quote.create(null, inner));
				return;
			}
			if (command === "divider") {
				const rule = nodes.horizontal_rule;
				if (rule === undefined) return;
				swap(rule.create());
				return;
			}
			if (command === "bullet" || command === "ordered" || command === "task") {
				const list = nodes[command === "ordered" ? "ordered_list" : "bullet_list"];
				const item = nodes.list_item;
				const inner = paragraphOf(place.node);
				if (list === undefined || item === undefined || inner === null) return;
				swap(list.create(null, item.create(command === "task" ? { checked: false } : null, inner)));
				return;
			}
			if (command === "code") {
				const code = nodes.code_block;
				if (code === undefined) return;
				swap(code.create(null, textOf(place.node)));
				return;
			}
			const table = nodes.table;
			const row = nodes.table_row;
			const header = nodes.table_header;
			const cell = nodes.table_cell;
			const paragraph = nodes.paragraph;
			if (table === undefined || row === undefined || header === undefined || cell === undefined || paragraph === undefined) return;
			const box = (head: boolean) => (head ? header : cell).create(null, paragraph.create());
			swap(
				table.create(null, [
					row.create(null, [box(true), box(true), box(true)]),
					row.create(null, [box(false), box(false), box(false)]),
					row.create(null, [box(false), box(false), box(false)]),
				]),
			);
		});
		return added;
	}


	function allowEditorIcons(): void {
		const trusted = (
			window as Window & {
				trustedTypes?: {
					defaultPolicy: unknown;
					createPolicy: (name: string, rules: { createHTML: (input: string) => string }) => void;
				};
			}
		).trustedTypes;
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
		let releaseMenu = () => {};
		let releaseDrag = () => {};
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
					// Open above the caret when there is room. Crepe flips it when that side does not fit.
					[Crepe.Feature.BlockEdit]: {
						slashMenu: {
							floatingUIOptions: {
								placement: "top-start",
							},
						},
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
			live = crepe;
			releaseMenu = holdMenuInView(root);
			releaseDrag = dragBlocks(crepe, root);
		})();

		return () => {
			destroyed = true;
			releaseMenu();
			releaseDrag();
			live = undefined;
			const current = instance;
			instance = undefined;
			void current?.destroy();
		};
	});
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<div
				bind:this={ref}
				{...props}
				data-slot={dataSlot}
				class={cn("markdown-editor-host text-foreground w-full min-w-0 text-base select-text", className)}
				oncontextmenucapture={rememberLine}
				{...restProps}
			></div>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content>
		<ContextMenu.Item
			onSelect={(event) => {
				event.preventDefault();
				if (editLine("add")) commandsOpen = true;
			}}
		>
			Add a line
		</ContextMenu.Item>
		<ContextMenu.Sub bind:open={commandsOpen}>
			<ContextMenu.SubTrigger>Commands</ContextMenu.SubTrigger>
			<ContextMenu.SubContent class="max-h-80 overflow-y-auto">
				{#each commandGroups as group, index (group.label)}
					{#if index > 0}
						<ContextMenu.Separator />
					{/if}
					<ContextMenu.Label>{group.label}</ContextMenu.Label>
					<ContextMenu.Group>
						{#each group.items as item (item.id)}
							<ContextMenu.Item onSelect={() => editLine(item.id)}>{item.label}</ContextMenu.Item>
						{/each}
					</ContextMenu.Group>
				{/each}
			</ContextMenu.SubContent>
		</ContextMenu.Sub>
	</ContextMenu.Content>
</ContextMenu.Root>

<style>
  /* Crepe's sheet pads the words by 120px a side and paints a white page. The old editor
     filled the card and used the page's own type, so the words run the width of the card.
     The caret, the selection bar and the slash menu read Crepe's color variables. Those
     stay on the page's own tokens, and the caret is not stretched with the paragraphs. */
  :global([data-slot="card"]:has(.markdown-editor-host)) {
    overflow: visible;
  }

  .markdown-editor-host :global(.milkdown) {
    width: 100%;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: inherit;
    /* The page font has no italic face, and the page turns synthesis off. The editor
       still has to show emphasis. */
    font-synthesis: style;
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
    --crepe-color-hover: color-mix(in srgb, var(--foreground) 14%, var(--popover));
    --crepe-color-selected: color-mix(in srgb, var(--foreground) 18%, var(--popover));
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

  .markdown-editor-host :global(.milkdown .milkdown-slash-menu) {
    z-index: 40;
    overflow: auto;
    overscroll-behavior: contain;
  }

  .markdown-editor-host :global(.milkdown .milkdown-block-handle) {
    display: none !important;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror *::selection) {
    background: var(--selection);
    color: var(--selection-foreground);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > *:hover),
  .markdown-editor-host :global(.milkdown .ProseMirror > [data-dragging="true"]) {
    background: color-mix(in srgb, var(--foreground) 14%, transparent);
    border-radius: 0.375rem;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > [data-dragging="true"]) {
    touch-action: none;
    cursor: grabbing;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > [data-drag-over="before"]) {
    box-shadow: inset 0 2px 0 var(--ring);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > [data-drag-over="after"]) {
    box-shadow: inset 0 -2px 0 var(--ring);
  }

  .markdown-editor-host :global(.milkdown em) {
    font-style: italic;
  }

  .markdown-editor-host :global(.milkdown .ProseMirror-focused) {
    --prosemirror-virtual-cursor-color: var(--foreground);
  }

  .markdown-editor-host :global(.milkdown .ProseMirror > :not(.prosemirror-virtual-cursor)) {
    width: 100%;
    max-width: none;
  }
</style>
