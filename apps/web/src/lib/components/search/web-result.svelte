<script lang="ts">
  import { tick } from "svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as DropdownMenu from "@unset-sh/ui/components/ui/dropdown-menu/index.js";
  import EngineAttribution from "./engine-attribution.svelte";
  import { localSearchImage, remoteSearchImage } from "./media-path.ts";
  import { whenBroken } from "./when-broken.ts";

  let {
    result,
    showThumbnail = false,
  }: {
    result: {
      title: string;
      url: string;
      snippet: string;
      engines: readonly string[];
      author?: string;
      publishedAt?: string;
      thumbnailPath?: string;
      thumbnailRemote?: string;
      duration?: string;
    };
    showThumbnail?: boolean;
  } = $props();
  let failedThumbnail = $state<string | undefined>();
  const thumbnail = $derived(
    showThumbnail ? (localSearchImage(result.thumbnailPath) ?? remoteSearchImage(result.thumbnailRemote)) : undefined,
  );
  const source = $derived(new URL(result.url));
  let detailsOpen = $state(false);
  let optionsButton = $state<HTMLButtonElement | null>(null);

  async function showDetails() {
    // Let the menu restore focus before the dialog takes ownership of it.
    await tick();
    detailsOpen = true;
  }
</script>

<article class="flex min-w-0 gap-3 sm:gap-6">
  <div class="min-w-0 flex-1">
    <div class="mb-1 flex min-w-0 items-center gap-3">
      <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted font-medium" aria-hidden="true"
        >{source.hostname.replace(/^www\./, "")[0]?.toUpperCase()}</span
      >
      <div class="min-w-0 text-sm leading-5">
        <p class="truncate font-medium">{source.hostname.replace(/^www\./, "")}</p>
        <p class="truncate text-muted-foreground">{source.hostname}{source.pathname === "/" ? "" : source.pathname}</p>
      </div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              bind:ref={optionsButton}
              variant="ghost"
              size="icon"
              aria-label={`Options for ${result.title}`}><Icon name="tabler:dots-vertical" /></Button
            >
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start">
          <DropdownMenu.Group
            ><DropdownMenu.Item onSelect={showDetails}>Result details</DropdownMenu.Item></DropdownMenu.Group
          >
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
    <h2 class="text-lg leading-7 font-medium sm:text-xl">
      <a href={result.url} rel="external noopener noreferrer nofollow" referrerpolicy="no-referrer" class="break-words"
        >{result.title}</a
      >
    </h2>
    {#if result.snippet || result.publishedAt}
      <p class="mt-1 mb-2 line-clamp-3 max-w-[70ch] text-base leading-6">
        {#if result.publishedAt}<time datetime={result.publishedAt}
            >{new Date(result.publishedAt).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" })}</time
          >{result.snippet ? " — " : ""}{/if}{result.snippet}
      </p>
    {/if}
    {#if result.author || result.duration}<p class="mb-2 text-sm text-muted-foreground">
        {result.author ?? ""}{result.author && result.duration ? " · " : ""}{result.duration ?? ""}
      </p>{/if}
    <EngineAttribution engines={result.engines} />
  </div>
  {#if thumbnail && thumbnail !== failedThumbnail}
    <a
      href={result.url}
      tabindex="-1"
      aria-hidden="true"
      rel="external noopener noreferrer nofollow"
      referrerpolicy="no-referrer"
      class="mt-5 shrink-0"
    >
      <img
        src={thumbnail}
        alt=""
        referrerpolicy="no-referrer"
        width="144"
        height="104"
        loading="lazy"
        decoding="async"
        class="h-[72px] w-[88px] rounded-xl object-cover sm:h-[88px] sm:w-[120px] lg:h-[104px] lg:w-[144px]"
        {@attach whenBroken(() => {
          failedThumbnail = thumbnail;
        })}
      />
    </a>
  {/if}
</article>

<Dialog.Root bind:open={detailsOpen}>
  <Dialog.Content
    onCloseAutoFocus={(event) => {
      event.preventDefault();
      optionsButton?.focus({ preventScroll: true });
    }}
  >
    <Dialog.Header
      ><Dialog.Title>Result details</Dialog.Title><Dialog.Description>{result.title}</Dialog.Description></Dialog.Header
    >
    <dl class="grid gap-3 text-sm">
      <div>
        <dt class="font-medium">Source</dt>
        <dd class="break-all">
          <a href={result.url} rel="external noopener noreferrer nofollow" referrerpolicy="no-referrer">{result.url}</a>
        </dd>
      </div>
      {#if result.author}<div>
          <dt class="font-medium">Author</dt>
          <dd>{result.author}</dd>
        </div>{/if}
      {#if result.publishedAt}<div>
          <dt class="font-medium">Published</dt>
          <dd>
            <time datetime={result.publishedAt}
              >{new Date(result.publishedAt).toLocaleDateString("en", { dateStyle: "long", timeZone: "UTC" })}</time
            >
          </dd>
        </div>{/if}
      {#if result.snippet}<div>
          <dt class="font-medium">Excerpt</dt>
          <dd>{result.snippet}</dd>
        </div>{/if}
    </dl>
    <EngineAttribution engines={result.engines} />
    <Dialog.Footer
      ><Button
        variant="outline"
        onclick={() => {
          detailsOpen = false;
        }}>Close</Button
      ></Dialog.Footer
    >
  </Dialog.Content>
</Dialog.Root>
