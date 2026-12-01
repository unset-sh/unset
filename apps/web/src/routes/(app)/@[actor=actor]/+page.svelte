<script lang="ts">
  import { CARD_TYPES } from "#lib/card-board/card-types.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  type PublicDocument = PageProps["data"]["documents"][number];
  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });
  // Every card on a page is a text card so far.
  const textRules = () => CARD_TYPES.text;
  const placed = $derived(arrange(data.documents, (document) => document.layout ?? null, textRules));
</script>

<ProfileHeader
  name={data.name}
  {letter}
  handle={data.profile.handle}
  did={data.profile.did}
  description={data.profile.description}
/>
<CardBoard {placed} rulesOf={textRules} keyOf={(_: unknown, index: number) => index}>
  {#snippet cell({ item, position, count }: Shown<PublicDocument>)}
    <Card.Root>
      <!-- A card's words scroll inside its cell, so the region takes focus to scroll from the keyboard. -->
      <Card.Content data-board-scroll tabindex={0} role="region" aria-label="Text card, {position + 1} of {count}">
        <MarkdownDocument content={item.text} />
      </Card.Content>
    </Card.Root>
  {/snippet}
</CardBoard>
