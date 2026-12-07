<script lang="ts" module>
  export type ImageResult = {
    id: string;
    title: string;
    url: string;
    engines: readonly string[];
    snippet?: string;
    author?: string;
    publishedAt?: string;
    imageUrl?: string;
    /** Approved same-origin paths only; raw provider URLs must never be passed here. */
    thumbnailPath?: string;
    previewPath?: string;
    /** The host's own picture URLs, sent only when the member chose to load them (remoteSearchImage). */
    thumbnailRemote?: string;
    previewRemote?: string;
    width?: number;
    height?: number;
    format?: string;
    size?: string;
  };
</script>

<script lang="ts">
  import { tick } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import EngineAttribution from "./engine-attribution.svelte";
  import { localSearchImage, remoteSearchImage } from "./media-path.ts";
  import { whenBroken } from "./when-broken.ts";
  let { results }: { results: readonly ImageResult[] } = $props();
  const desktop = new MediaQuery("(min-width: 1200px)");
  let selection = $state.raw<{ results: readonly ImageResult[]; id: string } | null>(null);
  const selectedId = $derived(selection?.results === results ? selection.id : null);
  const selected = $derived(results.find((result) => result.id === selectedId));
  let trigger = $state<HTMLButtonElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  let panel = $state<HTMLElement | null>(null);
  let failed = $state<string[]>([]);
  const available = (path?: string, remote?: string) => {
    const normalized = localSearchImage(path) ?? remoteSearchImage(remote);
    return normalized !== undefined && !failed.includes(normalized) ? normalized : undefined;
  };
  async function select(result: ImageResult, button: HTMLButtonElement) {
    selection = { results, id: result.id };
    trigger = button;
    await tick();
    if (desktop.current) heading?.focus({ preventScroll: true });
  }
  function close() {
    selection = null;
    trigger?.focus({ preventScroll: true });
  }
  function escape(event: KeyboardEvent) {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      close();
    }
  }
  $effect(() => {
    if (desktop.current && selected) {
      void tick().then(() => heading?.focus({ preventScroll: true }));
    }
  });
</script>

<svelte:window
  onkeydown={(event) => {
    if (desktop.current && event.target instanceof Node && panel?.contains(event.target)) escape(event);
  }}
/>

{#snippet preview(result: ImageResult)}
  {@const image =
    available(result.previewPath, result.previewRemote) ?? available(result.thumbnailPath, result.thumbnailRemote)}
  {#if image}
    <img
      src={image}
      alt={result.title}
      referrerpolicy="no-referrer"
      class="max-h-[45vh] w-full rounded-xl object-contain"
      {@attach whenBroken(() => {
        failed = [...failed, image];
      })}
    />
    {#if result.previewPath && failed.includes(localSearchImage(result.previewPath) ?? "")}<p
        class="text-sm text-muted-foreground"
      >
        Full image unavailable.
      </p>{/if}
  {:else}<p class="flex min-h-40 items-center justify-center rounded-xl bg-muted text-sm text-muted-foreground">
      Image unavailable
    </p>{/if}
  <h3 class="text-xl font-medium">{result.title}</h3>
  <a href={result.url} rel="external noopener noreferrer nofollow" referrerpolicy="no-referrer" class="break-all"
    >{new URL(result.url).hostname}</a
  >
  {#if result.snippet}<p>{result.snippet}</p>{/if}
  <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
    {#if result.author}<dt class="text-muted-foreground">Author</dt>
      <dd>{result.author}</dd>{/if}
    {#if result.publishedAt}<dt class="text-muted-foreground">Published</dt>
      <dd><time datetime={result.publishedAt}>{result.publishedAt.slice(0, 10)}</time></dd>{/if}
    {#if result.width && result.height}<dt class="text-muted-foreground">Dimensions</dt>
      <dd>{result.width} × {result.height}</dd>{/if}
    {#if result.format}<dt class="text-muted-foreground">Format</dt>
      <dd>{result.format}</dd>{/if}
    {#if result.size}<dt class="text-muted-foreground">Size</dt>
      <dd>{result.size}</dd>{/if}
  </dl>
  <EngineAttribution engines={result.engines} />
  <div class="flex flex-wrap gap-3">
    <Button href={result.url} rel="external noopener noreferrer nofollow" referrerpolicy="no-referrer">Open page</Button
    >
    {#if result.imageUrl}<Button
        href={result.imageUrl}
        variant="outline"
        rel="external noopener noreferrer nofollow"
        referrerpolicy="no-referrer">View image</Button
      >{/if}
  </div>
{/snippet}

<div
  class={[
    "grid items-start gap-6",
    desktop.current && selected ? "grid-cols-[minmax(0,1fr)_minmax(360px,440px)]" : "grid-cols-1",
  ]}
>
  <ol
    class={[
      "grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,132px),1fr))] gap-x-4 gap-y-6 p-0 sm:grid-cols-3",
      !selected && "xl:grid-cols-4 2xl:grid-cols-5",
    ]}
    aria-label="Image results"
  >
    {#each results as result (result.id)}
      {@const thumbnail = available(result.thumbnailPath, result.thumbnailRemote)}
      <li class="min-w-0">
        <button
          type="button"
          class="group w-full text-left"
          aria-label={`Preview ${result.title}`}
          aria-pressed={selectedId === result.id}
          onclick={(event) => select(result, event.currentTarget)}
          onkeydown={(event) => {
            if (selectedId === result.id) escape(event);
          }}
        >
          <span
            class="flex aspect-[3/2] w-full items-center justify-center overflow-hidden rounded-xl bg-muted group-aria-pressed:outline group-aria-pressed:outline-2 group-aria-pressed:outline-foreground group-aria-pressed:outline-offset-2"
          >
            {#if thumbnail}<img
                src={thumbnail}
                alt=""
                referrerpolicy="no-referrer"
                class="size-full object-cover"
                loading="lazy"
                decoding="async"
                {@attach whenBroken(() => {
                  failed = [...failed, thumbnail];
                })}
              />{:else}<span class="text-sm text-muted-foreground">Image unavailable</span>{/if}
          </span>
          <span class="mt-2 block line-clamp-2 font-medium">{result.title}</span>
          <span class="block truncate text-sm text-muted-foreground">{new URL(result.url).hostname}</span>
          {#if result.width && result.height}<span class="block text-sm text-muted-foreground"
              >{result.width} × {result.height}{result.format ? ` · ${result.format}` : ""}</span
            >{/if}
        </button>
        <EngineAttribution engines={result.engines} />
      </li>
    {/each}
  </ol>
  {#if selected && desktop.current}
    <aside
      aria-labelledby="image-preview-heading"
      class="sticky top-20 flex min-w-0 flex-col gap-4 border-l pl-6"
      bind:this={panel}
    >
      <div class="flex items-center justify-between gap-3">
        <h2 id="image-preview-heading" bind:this={heading} tabindex="-1" class="text-xl font-semibold">Preview</h2>
        <Button variant="ghost" size="icon" aria-label="Close preview" onclick={close}><Icon name="tabler:x" /></Button>
      </div>
      {@render preview(selected)}
    </aside>
  {:else if selected}
    <Dialog.Root
      open={true}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Content
        class="h-dvh max-h-dvh max-w-none overflow-y-auto rounded-none sm:max-w-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger?.focus({ preventScroll: true });
        }}
      >
        <Dialog.Header
          ><Dialog.Title>Image preview</Dialog.Title><Dialog.Description class="sr-only"
            >{selected.title}</Dialog.Description
          ></Dialog.Header
        >
        <div class="flex flex-col gap-4">{@render preview(selected)}</div>
      </Dialog.Content>
    </Dialog.Root>
  {/if}
</div>
