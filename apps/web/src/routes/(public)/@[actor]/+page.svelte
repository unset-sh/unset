<script lang="ts">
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
<main id="main" tabindex="-1" class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
  <header class="flex flex-col gap-4">
    <div class="flex items-center gap-4">
      <span
        aria-hidden="true"
        class="bg-muted text-muted-foreground flex size-16 items-center justify-center rounded-xl text-xl font-medium"
        >{letter}</span
      >
      <div class="flex min-w-0 flex-col gap-1">
        <h1 id="profile-name" class="text-2xl font-medium break-all">{data.name}</h1>
        {#if data.profile.handle}
          <p class="text-muted-foreground text-sm break-all">{data.profile.handle}</p>
        {/if}
      </div>
    </div>
    {#if data.profile.description}
      <p class="max-w-prose text-sm leading-relaxed whitespace-pre-line break-words">{data.profile.description}</p>
    {/if}
    <dl>
      <dt class="text-muted-foreground text-sm">DID</dt>
      <dd><code class="break-all">{data.profile.did}</code></dd>
    </dl>
  </header>
  {#each data.documents as document, index (index)}
    <Card.Root>
      <Card.Content>
        <div
          class="flex flex-col gap-3 text-sm leading-relaxed break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
        >
          {@html document}
        </div>
      </Card.Content>
    </Card.Root>
  {/each}
</main>
