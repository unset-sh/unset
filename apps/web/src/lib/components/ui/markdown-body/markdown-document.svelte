<script lang="ts">
	import { Streamdown } from "svelte-streamdown";
	import { displayMarkdown, httpHref } from "./display-markdown.ts";
	import MarkdownCodeBlock from "./markdown-code-block.svelte";

	let { content, copy = false }: { content: string; copy?: boolean } = $props();

	// Footnotes are plain text, and a picture is its description whose address never reaches Streamdown
	// (plainFootnotes and hidePictureAddresses say why).
	const shown = $derived(displayMarkdown(content));
</script>

<!-- Stored page text. Raw HTML stays text, a picture is its description, and only an http(s) link is a link.
     A fence renders through the code block. Inline code stays inline. A markdown heading is one level below the
     profile name, the page's only h1. Math renders as its source through Streamdown's default MathFallback. -->
<!-- Temporary, until brand has a style for rendered markdown (heading scale, lists, links, inline code, quotes,
     tables): Streamdown's shadcn theme classes live in node_modules, which Tailwind does not scan, so most of them
     never reach the CSS. The classes written here are the minimum a reader needs: link underlines, list markers and
     headings that stand out. -->
<Streamdown
	content={shown}
	static
	controls={{ code: { copy, download: false }, table: false, mermaid: false }}
	renderHtml={false}
	parseIncompleteMarkdown={false}
	blockedLink="label"
	allowedLinkPrefixes={["https://", "http://"]}
	allowedImagePrefixes={[]}
	animation={{ enabled: false }}
	baseTheme="shadcn"
	components={{ code: MarkdownCodeBlock, mermaid: MarkdownCodeBlock }}
	class="flex flex-col gap-3 text-sm leading-relaxed break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
>
	{#snippet heading({ children, token })}
		<svelte:element this={`h${Math.min(token.depth + 1, 6)}`} class="font-semibold">
			{@render children()}
		</svelte:element>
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
