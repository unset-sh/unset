<script lang="ts">
	import { getContext } from "svelte";
	import { useHighlightedCode } from "#lib/hooks/use-highlighted-code.svelte.js";
	import * as CodeBlock from "#lib/components/ui/code-block/index.js";

	let {
		token,
		incomplete,
	}: {
		token: { text: string; lang?: string };
		incomplete: boolean;
		id?: string;
		animate?: boolean;
	} = $props();

	const readCopy = getContext<(() => boolean) | undefined>("markdown-code-copy");
	const showCopy = $derived(readCopy?.() ?? false);
	const language = $derived(token.lang?.split(/\s/)[0] ?? "");
	const lines = useHighlightedCode(
		() => token.text,
		() => language,
	);
</script>

<CodeBlock.Root>
	<CodeBlock.Header>
		<CodeBlock.Title>{language || "text"}</CodeBlock.Title>
		{#if showCopy}
			<CodeBlock.Actions>
				<CodeBlock.CopyButton value={token.text} disabled={incomplete} />
			</CodeBlock.Actions>
		{/if}
	</CodeBlock.Header>
	<CodeBlock.Content>
		{#each lines.current as line, index (index)}
			<CodeBlock.Line code={line} />
		{/each}
	</CodeBlock.Content>
</CodeBlock.Root>
