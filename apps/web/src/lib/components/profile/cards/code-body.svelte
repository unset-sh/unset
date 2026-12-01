<!--
  A code card: brand's code block, run to the card's edge (Alex, 2026-12-01: full bleed, no padding), with the file's
  name and its language in the header, a copy button, and the lines highlighted as a text card's code fence is
  (#lib/hooks/use-highlighted-code.svelte.ts). A language the highlighter does not know shows plain.
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import * as CodeBlock from "#lib/components/ui/code-block/index.js";
  import { useHighlightedCode } from "#lib/hooks/use-highlighted-code.svelte.js";

  let { card, label }: { card: CardOf<"code">; label: string } = $props();

  const lines = useHighlightedCode(
    () => card.text,
    () => card.language ?? "",
  );
</script>

<CodeBlock.Root class="min-h-0 flex-1">
  <CodeBlock.Header>
    <CodeBlock.Title>{card.fileName ?? card.language ?? "Code"}</CodeBlock.Title>
    {#if card.fileName !== undefined && card.language !== undefined}
      <Badge variant="outline">{card.language}</Badge>
    {/if}
    <CodeBlock.Actions>
      <CodeBlock.CopyButton value={card.text} />
    </CodeBlock.Actions>
  </CodeBlock.Header>
  <CodeBlock.Content class="min-h-0 flex-1" aria-label={label}>
    {#each lines.current as line, index (index)}
      <CodeBlock.Line code={line} />
    {/each}
  </CodeBlock.Content>
</CodeBlock.Root>
