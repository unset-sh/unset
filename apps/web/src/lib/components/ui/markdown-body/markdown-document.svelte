<script lang="ts">
	import { setContext } from "svelte";
	import { Streamdown } from "svelte-streamdown";
	import { hidePictureAddresses, httpHref } from "./display-markdown.ts";
	import MarkdownCodeBlock from "./markdown-code-block.svelte";
	import MarkdownMath from "./markdown-math.svelte";

	let { content, copy = false }: { content: string; copy?: boolean } = $props();

	setContext("markdown-code-copy", () => copy);

	// A picture is its description. The address is removed before rendering, including an at:// library
	// link, and a fenced sample is left untouched.
	const shown = $derived(hidePictureAddresses(content));
</script>

<!-- Stored page text. Raw HTML stays text, a picture is its description, and only an http(s) link is a link.
     A fence renders through the code block. Inline code stays inline. -->
<Streamdown
	content={shown}
	static
	controls={false}
	renderHtml={false}
	parseIncompleteMarkdown={false}
	blockedLink="label"
	allowedLinkPrefixes={["https://", "http://"]}
	allowedImagePrefixes={[]}
	animation={{ enabled: false }}
	baseTheme="shadcn"
	components={{ code: MarkdownCodeBlock, mermaid: MarkdownCodeBlock, math: MarkdownMath }}
	class="flex flex-col gap-3 text-sm leading-relaxed break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
>
	{#snippet codespan({ children })}
		<code class="bg-muted rounded-sm px-1 py-0.5 font-mono text-[0.9em]">{@render children()}</code>
	{/snippet}
	{#snippet link({ children, token })}
		{@const href = httpHref(token.href)}
		{#if href !== undefined}
			<a {href} rel="noopener noreferrer" target="_blank">{@render children()}</a>
		{:else}
			{@render children()}
		{/if}
	{/snippet}
	{#snippet image({ children })}
		{@render children()}
	{/snippet}
</Streamdown>
