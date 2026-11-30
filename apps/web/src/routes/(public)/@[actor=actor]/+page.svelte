<script lang="ts">
  import CardCell from "#lib/components/profile/card-cell.svelte";
  import CardGrid from "#lib/components/profile/card-grid.svelte";
  import PublicFrame from "#lib/components/shell/public-frame.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import { arrange } from "#lib/page-grid.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });
  const placed = $derived(arrange(data.documents, (document) => document.layout ?? null));
</script>

<PublicFrame>
  <ProfileHeader
    name={data.name}
    {letter}
    handle={data.profile.handle}
    did={data.profile.did}
    description={data.profile.description}
  />
  <CardGrid>
    {#each placed as { item, index, place } (index)}
      <CardCell {place}>
        <Card.Root class="flex-1">
          <Card.Content>
            <MarkdownDocument content={item.text} />
          </Card.Content>
        </Card.Root>
      </CardCell>
    {/each}
  </CardGrid>
</PublicFrame>
