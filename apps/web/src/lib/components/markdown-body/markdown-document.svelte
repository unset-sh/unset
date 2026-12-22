<script lang="ts">
  import { Streamdown } from "svelte-streamdown";
  import { displayMarkdown, httpHref } from "./display-markdown.ts";
  import MarkdownCodeBlock from "./markdown-code-block.svelte";
  import { usePageWork } from "./page-work.ts";

  let { content, copy = false }: { content: string; copy?: boolean } = $props();

  // Footnotes are plain text, and a picture is its description whose address never reaches Streamdown
  // (plainFootnotes and hidePictureAddresses say why).
  const page = usePageWork();
  const share = page.share(() => displayMarkdown(content, page));
  const shown = $derived.by(share.run);
  $effect(() => share.free);
</script>

<!-- Stored page text. Raw HTML stays text, a picture is its description, and only an http(s) link is a link.
     A fence renders through the code block. Inline code stays inline. A markdown heading is one level below the
     profile name, the page's only h1. Math renders as its source through Streamdown's default MathFallback. -->
<!-- Brand's prose recipe sets the size, heading scale and quote bar. Temporary, until brand also styles lists, links, inline code
     and tables: Streamdown's theme classes live in node_modules, which Tailwind does not scan, so these are the minimum. -->
<div data-prose dir="auto">
  {#if shown === undefined}
    <!-- Too much work to read as Markdown (displayMarkdown): the words as they were written. -->
    <p class="break-words whitespace-pre-wrap">{content}</p>
  {:else}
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
      class="flex flex-col gap-3 break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
    >
      {#snippet heading({ children, token })}
        <svelte:element this={`h${Math.min(token.depth + 1, 6)}`} data-level={token.depth}>
          {@render children()}
        </svelte:element>
      {/snippet}
      {#snippet link({ children, token })}
        {@const href = httpHref(token.href)}
        {#if href !== undefined}
          <a {href} rel="external noopener noreferrer nofollow ugc" target="_blank">{@render children()}</a>
        {:else}
          {@render children()}
        {/if}
      {/snippet}
      {#snippet image({ children })}
        {@render children()}
      {/snippet}
    </Streamdown>
  {/if}
</div>
