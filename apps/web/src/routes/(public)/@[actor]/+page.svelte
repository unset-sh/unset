<script lang="ts">
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const profile = $derived(data.profile);
  const name = $derived(
    profile.displayName ?? (profile.handle === "handle.invalid" ? profile.did : profile.handle) ?? profile.did,
  );
  const letter = $derived.by(() => {
    const first = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)[Symbol.iterator]().next()
      .value?.segment;
    return (first ?? "?").toLocaleUpperCase("en");
  });
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >Skip to content</a
>
<main id="main" tabindex="-1" class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
  <p
    class="bg-muted text-muted-foreground flex size-16 items-center justify-center rounded-md text-xl"
    aria-hidden="true"
  >
    {letter}
  </p>
  <h1 class="text-2xl font-semibold break-all">{name}</h1>
  {#if profile.handle}
    <p class="text-muted-foreground break-all">{profile.handle}</p>
  {/if}
  {#if profile.description}
    <p class="whitespace-pre-line break-all">{profile.description}</p>
  {/if}
  <dl>
    <dt class="text-sm">DID</dt>
    <dd><code class="break-all">{profile.did}</code></dd>
  </dl>
</main>
