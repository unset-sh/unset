<!--
  A code card: brand's code block, run to the card's edge (Alex, 2026-12-01: full bleed, no padding), with the file's
  name and its language in the header (brand's data-code recipe, its border following the card's surface), a copy
  button, and the lines highlighted as a text card's code fence is
  (#lib/hooks/use-highlighted-code.svelte.ts). A language the highlighter does not know shows plain; a card with none
  is highlighted as its file name's extension says (highlighter.ts languageOfFile), as the lexicon asks of readers.
  The lines' <pre> scrolls sideways and takes focus (code-block-content), so the keyboard scrolls it too (WCAG 2.1.1); it
  is a named region, since a <pre>'s own role (generic) cannot carry a name (WAI-ARIA 1.2, aria-label).
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as CodeBlock from "#lib/components/ui/code-block/index.js";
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
