<script lang="ts">
	import * as Card from "#lib/components/ui/card/index.js";
	import { MarkdownBody } from "#lib/components/ui/markdown-body/index.ts";

	let {
		value = $bindable(""),
		images,
		title = "Text",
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
	<Card.Header>
		<Card.Title id={titleId}>{title}</Card.Title>
	</Card.Header>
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
