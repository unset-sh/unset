<script lang="ts">
  import { useHighlightedCode } from "#lib/hooks/use-highlighted-code.svelte.js";
  import { useStreamdown } from "svelte-streamdown";
  import * as CodeBlock from "@unset-sh/ui/components/ui/code-block/index.js";

  let {
    token,
    incomplete,
  }: {
    token: { text: string; lang?: string };
    incomplete: boolean;
    id?: string;
    animate?: boolean;
  } = $props();

  // Streamdown's own controls say whether a block has a copy button (MarkdownDocument's `copy`), and its lexer has
  // already cut the fence's info string down to the language (svelte-streamdown 5.1.1 dist/marked/index.js).
  const streamdown = useStreamdown();
  const showCopy = $derived(streamdown.controls.codeCopy);
  const language = $derived(token.lang ?? "");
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
