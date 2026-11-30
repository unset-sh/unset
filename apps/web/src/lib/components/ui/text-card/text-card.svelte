<script lang="ts">
	import * as Card from "#lib/components/ui/card/index.js";
	import { MarkdownBody } from "#lib/components/ui/markdown-body/index.ts";

	let {
		value = $bindable(""),
		images,
		title,
		placeholder = "Write…",
		readonly = false,
	}: {
		value?: string;
		images?: readonly unknown[];
		title?: string;
		placeholder?: string;
		readonly?: boolean;
	} = $props();

	const titleId = $props.id();
</script>

<Card.Root>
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
