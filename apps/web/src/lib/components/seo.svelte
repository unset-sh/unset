<script lang="ts">
  import { jsonLd, type PageSeo, type SharingCard } from "#lib/seo.ts";

  let { seo, sharing }: { seo?: PageSeo | undefined; sharing?: SharingCard | undefined } = $props();

  const card = $derived(seo ? { ...seo, description: seo.sharingDescription } : sharing);
</script>

<svelte:head>
  <meta name="robots" content={seo?.indexable ? "index, follow, max-image-preview:large" : "noindex"} />
  {#if seo}
    <title>{seo.title}</title>
    <meta name="description" content={seo.description} />
    <link rel="canonical" href={seo.canonical} />
    <meta property="og:url" content={seo.canonical} />
    {#if seo.structuredData}
      <svelte:element this={"script"} type="application/ld+json">{jsonLd(seo.structuredData)}</svelte:element>
    {/if}
  {/if}
  {#if card}
    <meta property="og:site_name" content="unset" />
    <meta property="og:type" content={seo?.type ?? "website"} />
    <meta property="og:title" content={card.title} />
    <meta property="og:description" content={card.description} />
    <meta property="og:image" content={card.image.url} />
    <meta property="og:image:alt" content={card.image.alt} />
    <meta property="og:image:width" content={String(card.image.width)} />
    <meta property="og:image:height" content={String(card.image.height)} />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content={card.title} />
    <meta name="twitter:description" content={card.description} />
    <meta name="twitter:image" content={card.image.url} />
    <meta name="twitter:image:alt" content={card.image.alt} />
  {/if}
</svelte:head>
