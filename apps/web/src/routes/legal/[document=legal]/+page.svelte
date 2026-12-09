<script lang="ts">
  // A legal page: its title, the placeholder notice, its version, then the document. No script runs here.
  import { resolve } from "$app/paths";
  import LegalDocument from "#lib/components/markdown-body/legal-document.svelte";
  import Wordmark from "#lib/components/wordmark.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{data.document.title} · Unset</title></svelte:head>

<header class="mx-auto flex w-full max-w-2xl items-center justify-between gap-4 px-4 pt-4">
  <Wordmark />
  <a class="inline-flex min-h-11 items-center text-sm underline" href={resolve("/(app)/home")}>Back to unset.sh</a>
</header>
<main id="main" class="mx-auto w-full max-w-2xl px-4 pt-6 pb-10">
  <article aria-labelledby="legal-title" class="flex flex-col gap-4">
    <h1 id="legal-title" class="text-3xl font-semibold tracking-tight md:text-4xl">{data.document.title}</h1>
    <p class="text-sm text-muted-foreground">
      Version {data.document.version}. This page is a placeholder: it has not been reviewed by a lawyer, and it is not
      legal advice.
    </p>
    <LegalDocument content={data.document.markdown} />
    <nav aria-label="Legal pages" class="mt-6 flex flex-wrap gap-4 text-sm">
      <a class="underline" href={resolve("/legal/[document=legal]", { document: "terms" })}>Terms</a>
      <a class="underline" href={resolve("/legal/[document=legal]", { document: "privacy" })}>Privacy</a>
      <a class="underline" href={resolve("/legal/[document=legal]", { document: "domains" })}>Our domains</a>
      <a class="underline" href={resolve("/")}>unset.sh</a>
    </nav>
  </article>
</main>
