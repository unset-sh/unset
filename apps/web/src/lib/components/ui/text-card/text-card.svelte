<script lang="ts">
	import type { Surface } from "#lib/card-surface.ts";
	import * as Card from "#lib/components/ui/card/index.js";
	import { MarkdownBody, type WordsActions } from "#lib/components/ui/markdown-body/index.ts";

	let {
		value = $bindable(""),
		actions = $bindable(null),
		images,
		title,
		label = "Card text",
		placeholder = "Write…",
		readonly = false,
		autofocus = false,
		surface = "filled",
	}: {
		value?: string;
		images?: readonly unknown[];
		title?: string;
		/** The text's accessible name when the card has no title. */
		label?: string;
		placeholder?: string;
		readonly?: boolean;
		autofocus?: boolean;
		/** How the card's outer surface is drawn; brand styles each one. */
		surface?: Surface;
		/** What a right-click menu runs on the words; set once the editor exists. */
		actions?: WordsActions | null | undefined;
	} = $props();

	const titleId = $props.id();
</script>

<Card.Root data-surface={surface} class="flex-1">
	{#if title !== undefined}
		<Card.Header>
			<Card.Title id={titleId}>{title}</Card.Title>
		</Card.Header>
	{/if}
	<Card.Content data-board-scroll>
		<MarkdownBody
			bind:value
			bind:actions
			{...(images === undefined ? {} : { images })}
			{placeholder}
			{readonly}
			{autofocus}
			{...(title === undefined ? { label } : { labelledby: titleId })}
		/>
	</Card.Content>
</Card.Root>
