<script lang="ts">
	import { Icon } from "#lib/components/icon/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Card from "#lib/components/ui/card/index.js";
	import { MarkdownBody } from "#lib/components/ui/markdown-body/index.ts";

	let {
		value = $bindable(""),
		images,
		title,
		placeholder = "Write…",
		readonly = false,
		ondragstart,
		ondragend,
		onnudge,
		ondelete,
	}: {
		value?: string;
		images?: readonly unknown[];
		title?: string;
		placeholder?: string;
		readonly?: boolean;
		ondragstart?: (event: DragEvent) => void;
		ondragend?: () => void;
		onnudge?: (direction: -1 | 1) => void;
		ondelete?: () => void;
	} = $props();

	const titleId = $props.id();
	const menuId = `${titleId}-options`;
	const anchor = `--card-${titleId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
	let surface = $state<"filled" | "outlined" | "plain">("filled");

	function beginDrag(event: DragEvent) {
		const card = event.currentTarget instanceof HTMLElement ? event.currentTarget.closest("[data-slot='card']") : null;
		if (card instanceof HTMLElement) event.dataTransfer?.setDragImage(card, 24, 24);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
		event.dataTransfer?.setData("text/plain", "card");
		ondragstart?.(event);
	}

	function onMoveKey(event: KeyboardEvent) {
		if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
			event.preventDefault();
			onnudge?.(-1);
		} else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
			event.preventDefault();
			onnudge?.(1);
		}
	}
</script>

<Card.Root data-surface={surface} class="relative flex h-full min-h-24 min-w-0 flex-1 flex-col">
	{#if ondragstart !== undefined}
		<button
			type="button"
			draggable="true"
			aria-label="Move card"
			class="card-hover-only text-muted-foreground absolute top-0 left-1/2 z-20 flex size-8 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-md bg-card ring-1 ring-border hover:bg-accent active:cursor-grabbing"
			ondragstart={beginDrag}
			ondragend={() => ondragend?.()}
			onkeydown={onMoveKey}
		>
			<Icon name="tabler:grip-vertical" size={16} />
		</button>
	{/if}
	<Button
		type="button"
		variant="ghost"
		size="icon-sm"
		popovertarget={menuId}
		popovertargetaction="toggle"
		aria-label="Card options"
		class="card-hover-only text-muted-foreground absolute top-2 end-2 z-20"
		style="anchor-name: {anchor}"
	>
		<Icon name="more" size={16} />
	</Button>
	<section
		id={menuId}
		popover="auto"
		aria-label="Card options"
		class="card-options bg-popover text-popover-foreground m-0 w-56 max-w-[calc(100vw-1rem)] flex-col gap-3 rounded-lg border p-3 shadow-md open:flex"
		style="position-anchor: {anchor}"
	>
		<fieldset class="m-0 flex flex-col gap-1 border-0 p-0">
			<legend class="text-muted-foreground px-2 py-1 font-mono text-xs tracking-wider uppercase">Style</legend>
			<label class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"><input type="radio" name="{menuId}-surface" value="filled" bind:group={surface} />Full</label>
			<label class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"><input type="radio" name="{menuId}-surface" value="outlined" bind:group={surface} />Outlined</label>
			<label class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"><input type="radio" name="{menuId}-surface" value="plain" bind:group={surface} />Transparent</label>
		</fieldset>
		{#if ondelete !== undefined}
			<button type="button" class="text-destructive rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent" onclick={ondelete}>
				Delete
			</button>
		{/if}
	</section>
	{#if title !== undefined}
		<Card.Header>
			<Card.Title id={titleId}>{title}</Card.Title>
		</Card.Header>
	{/if}
	<Card.Content>
		<MarkdownBody
			bind:value
			{...(images === undefined ? {} : { images })}
			{placeholder}
			{readonly}
			aria-labelledby={titleId}
		/>
	</Card.Content>
</Card.Root>

<style>
	.card-options {
		position-area: block-end span-inline-start;
		position-try-fallbacks: flip-block, flip-inline;
		max-height: min(20rem, calc(100dvh - 1rem));
		overflow: auto;
	}

	/* The menu and the border drag handle show while the pointer is on the card. */
	.card-hover-only {
		opacity: 0;
		pointer-events: none;
	}

	.card-hover-only:focus-visible,
	:global([data-slot="card"]:hover) .card-hover-only,
	:global([data-slot="card"]:has(:popover-open)) .card-hover-only {
		opacity: 1;
		pointer-events: auto;
	}

	:global([data-slot="card"][data-surface="outlined"]) {
		background: transparent;
		box-shadow: none;
		border: 1px solid var(--border);
	}

	:global([data-slot="card"][data-surface="plain"]) {
		background: transparent;
		box-shadow: none;
	}
</style>
