<script lang="ts">
  import * as Card from "#lib/components/ui/card/index.js";
  import { Separator } from "#lib/components/ui/separator/index.js";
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
<main id="main" tabindex="-1" class="mx-auto flex w-full max-w-3xl flex-col px-4 py-10">
  <Card.Root role="region" aria-labelledby="profile-name">
    <Card.Header>
      <span
        role="img"
        aria-label={data.name}
        class="bg-muted text-muted-foreground mb-2 flex size-16 items-center justify-center rounded-md text-xl"
      >
        <span aria-hidden="true">{letter}</span>
      </span>
      <Card.Title>
        <h1 id="profile-name" class="text-2xl font-semibold break-all">{data.name}</h1>
      </Card.Title>
      {#if data.profile.handle}
        <Card.Description class="break-all">{data.profile.handle}</Card.Description>
      {/if}
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      {#if data.profile.description}
        <p class="whitespace-pre-line break-words">{data.profile.description}</p>
        <Separator />
      {/if}
      <dl>
        <dt class="text-sm text-muted-foreground">DID</dt>
        <dd><code class="break-all">{data.profile.did}</code></dd>
      </dl>
    </Card.Content>
  </Card.Root>
</main>
