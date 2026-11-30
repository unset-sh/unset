<script lang="ts">
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >Skip to content</a
>
<main id="main" tabindex="-1" class="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-10">
  <ProfileHeader
    name={data.name}
    {letter}
    handle={data.profile.handle}
    did={data.profile.did}
    description={data.profile.description}
  />
  {#each data.documents as document, index (index)}
    <Card.Root>
      <Card.Content>
        <div
          class="flex flex-col gap-3 text-sm leading-relaxed break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
        >
          <!-- renderPublicMarkdown (lib/server/markdown-html.ts) drops raw HTML, escapes text and keeps only http(s) links. -->
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html document}
        </div>
      </Card.Content>
    </Card.Root>
  {/each}
</main>
