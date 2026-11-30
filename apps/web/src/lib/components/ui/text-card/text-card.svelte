<script lang="ts">
	// A text card: the shadcn card around the markdown editor, edited in place.
	import * as Card from "#lib/components/ui/card/index.js";
	import { MarkdownEditor } from "#lib/components/ui/markdown-editor/index.js";

	let {
		value = $bindable(""),
		title = "Text",
		placeholder = "Write…",
		readonly = false,
	}: {
		value?: string;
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
		<MarkdownEditor bind:value {placeholder} {readonly} aria-labelledby={titleId} />
	</Card.Content>
</Card.Root>
