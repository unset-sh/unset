<script lang="ts">
  import type { Surface } from "@unset-sh/card-grid";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { MarkdownBody, type WordsActions } from "#lib/components/markdown-body/index.ts";

  let {
    value = $bindable(""),
    actions = $bindable(null),
    images,
    title,
    label = "Card text",
    placeholder = "Write…",
    readonly = false,
    surface = "filled",
  }: {
    value?: string;
    images?: readonly unknown[];
    title?: string;
    /** The text's accessible name when the card has no title. */
    label?: string;
    placeholder?: string;
    readonly?: boolean;
    /** How the card's outer surface is drawn; brand styles each one. */
    surface?: Surface;
    /** What a right-click menu runs on the words; set once the editor exists. */
    actions?: WordsActions | null | undefined;
  } = $props();

  const titleId = $props.id();
</script>

<Card.Root data-surface={surface} class="flex-1">
  {#if title !== undefined}
    <Card.Header>
      <Card.Title id={titleId}>{title}</Card.Title>
    </Card.Header>
  {/if}
  <!-- The words fill the card, so a press anywhere on it puts the caret in them. -->
  <Card.Content data-board-scroll class="flex flex-col">
    <MarkdownBody
      class="flex flex-1 flex-col [&_.milkdown]:flex [&_.milkdown]:flex-1 [&_.milkdown]:flex-col [&_.ProseMirror]:flex-1"
      bind:value
      bind:actions
      {...images === undefined ? {} : { images }}
      {placeholder}
      {readonly}
      {...title === undefined ? { label } : { labelledby: titleId }}
    />
  </Card.Content>
</Card.Root>
