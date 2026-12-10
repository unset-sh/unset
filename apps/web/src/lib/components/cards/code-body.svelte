<!--
  A code card: brand's code block run to the card's edge, with the file's name and language in the header, a copy button,
  and lines highlighted as a text card's code fence is (#lib/hooks/use-highlighted-code.svelte.ts). A card with no language
  is highlighted by its file name's extension (highlighter.ts languageOfFile). The scrolling <pre> takes focus
  (WCAG 2.1.1) and is a named region.
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as CodeBlock from "@unset-sh/ui/components/ui/code-block/index.js";
  import { languageOfFile } from "#lib/highlight/highlighter.js";
  import { useHighlightedCode } from "#lib/hooks/use-highlighted-code.svelte.js";

  let { card, label }: { card: CardOf<"code">; label: string } = $props();

  const lines = useHighlightedCode(
    () => card.text,
    () => card.language ?? languageOfFile(card.fileName) ?? "",
  );
</script>

<CodeBlock.Root data-code>
  <CodeBlock.Header data-code-header>
    <CodeBlock.Title>{card.fileName ?? card.language ?? "Code"}</CodeBlock.Title>
    {#if card.fileName !== undefined && card.language !== undefined}
      <span data-code-lang>{card.language}</span>
    {/if}
    <CodeBlock.Actions>
      <CodeBlock.CopyButton value={card.text} />
    </CodeBlock.Actions>
  </CodeBlock.Header>
  <CodeBlock.Content role="region" aria-label={label}>
    {#each lines.current as line, index (index)}
      <CodeBlock.Line code={line} />
    {/each}
  </CodeBlock.Content>
</CodeBlock.Root>
