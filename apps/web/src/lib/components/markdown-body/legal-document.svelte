<script lang="ts">
  import { Streamdown } from "svelte-streamdown";
  import { legalHref } from "#lib/legal/href.ts";

  let { content }: { content: string } = $props();
</script>

<!-- A legal document from lib/legal: Markdown written in this repository, not by a member, rendered on the server with
     raw HTML off. A `#` heading sits under the page's h1. The link snippet replaces Streamdown's own link
     filter, so legalHref decides: a path on unset.sh, or an https link that opens with no referrer; anything else is text. -->
<div data-prose>
  <Streamdown
    {content}
    static
    controls={{ code: { copy: false, download: false }, table: false, mermaid: false }}
    renderHtml={false}
    parseIncompleteMarkdown={false}
    blockedLink="label"
    allowedLinkPrefixes={["https://"]}
    allowedImagePrefixes={[]}
    animation={{ enabled: false }}
    baseTheme="shadcn"
    class="flex flex-col gap-3 break-words [&_a]:underline [&_table]:w-full [&_td]:border-t [&_td]:py-1 [&_td]:pe-3 [&_th]:pe-3 [&_th]:text-start [&_ul]:list-disc [&_ul]:ps-5"
  >
    {#snippet heading({ children, token })}
      <svelte:element this={`h${Math.min(token.depth + 1, 6)}`} data-level={token.depth}>
        {@render children()}
      </svelte:element>
    {/snippet}
    {#snippet link({ children, token })}
      {@const href = legalHref(token.href)}
      {#if href === undefined}
        {@render children()}
      {:else if href.startsWith("/")}
        <!-- A path written in this repository's Markdown, checked by legalHref; resolve() takes only typed route ids. -->
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
        <a {href}>{@render children()}</a>
      {:else}
        <a {href} rel="external noopener noreferrer">{@render children()}</a>
      {/if}
    {/snippet}
  </Streamdown>
</div>
