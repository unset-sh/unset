<script lang="ts">
  import BoardCell from "#lib/components/profile/board-cell.svelte";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import { arrange } from "#lib/card-board/layout.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });
  const placed = $derived(arrange(data.documents, (document) => document.layout ?? null));
</script>

<ProfileHeader
  name={data.name}
  {letter}
  handle={data.profile.handle}
  did={data.profile.did}
  description={data.profile.description}
/>
<CardBoard>
  {#each placed as { item, index, place } (index)}
    <BoardCell {place}>
      <Card.Root class="flex-1">
        <Card.Content>
          <MarkdownDocument content={item.text} />
        </Card.Content>
      </Card.Root>
    </BoardCell>
  {/each}
</CardBoard>
