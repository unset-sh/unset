<!--
  Pictures shown large, one at a time, in a dialog that fills nearly the whole window, laid out as shadcn's carousel
  is: the picture in the middle, round previous and next buttons at its sides, and a count under it. The slides are a
  CSS scroll-snap row, so a swipe or a trackpad moves them as the platform does, and the buttons and the arrow keys
  scroll it by one slide. Full screen asks the browser to show the dialog alone (the Fullscreen API); Escape leaves
  full screen first, then closes the dialog.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";

  type Slide = { readonly key: string; readonly src: string; readonly width: number; readonly height: number };

  let {
    open = $bindable(false),
    slides,
    start = 0,
    title,
  }: { open?: boolean; slides: readonly Slide[]; start?: number; title: string } = $props();

  let frame = $state<HTMLElement | null>(null);
  let row = $state<HTMLElement | null>(null);
  let index = $state(0);
  let full = $state(false);
  const canFull = typeof document !== "undefined" && document.fullscreenEnabled;

  $effect(() => {
    if (!open || row === null) return;
    index = Math.min(start, slides.length - 1);
    row.scrollTo({ left: index * row.clientWidth, behavior: "instant" });
  });

  function go(step: number): void {
    if (row === null) return;
    const next = Math.max(0, Math.min(slides.length - 1, index + step));
    row.scrollTo({ left: next * row.clientWidth, behavior: "smooth" });
  }

  function settled(): void {
    if (row !== null && row.clientWidth > 0) index = Math.round(row.scrollLeft / row.clientWidth);
  }

  function keys(event: KeyboardEvent): void {
    if (event.key === "ArrowLeft") go(-1);
    else if (event.key === "ArrowRight") go(1);
    else return;
    event.preventDefault();
  }

  async function toggleFull(): Promise<void> {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await frame?.requestFullscreen();
  }
</script>

<svelte:document onfullscreenchange={() => (full = document.fullscreenElement !== null)} />

<Dialog.Root bind:open>
  <Dialog.Content
    bind:ref={frame}
    class="flex h-[92dvh] w-[96vw] max-w-none flex-col gap-3 p-3 sm:max-w-none data-[full=true]:h-dvh data-[full=true]:w-dvw data-[full=true]:rounded-none"
    data-full={full}
    onkeydown={keys}
    onEscapeKeydown={(event) => {
      if (document.fullscreenElement) event.preventDefault();
    }}
    showCloseButton={false}
  >
    <Dialog.Header class="flex flex-row items-center justify-between gap-2 pl-2">
      <Dialog.Title class="text-base">{title}</Dialog.Title>
      <Dialog.Description class="sr-only"
        >Use the arrow keys or the buttons to move between pictures.</Dialog.Description
      >
      <div class="flex items-center gap-1">
        {#if canFull}
          <Button variant="ghost" size="icon-sm" onclick={toggleFull}>
            <Icon
              name={full ? "tabler:minimize" : "tabler:maximize"}
              size={20}
              label={full ? "Leave full screen" : "Full screen"}
            />
          </Button>
        {/if}
        <Dialog.Close>
          {#snippet child({ props })}
            <Button variant="ghost" size="icon-sm" {...props}><Icon name="close" size={20} label="Close" /></Button>
          {/snippet}
        </Dialog.Close>
      </div>
    </Dialog.Header>
    <div class="relative min-h-0 flex-1" role="region" aria-roledescription="carousel" aria-label={title}>
      <ul
        bind:this={row}
        onscrollend={settled}
        class="m-0 flex size-full snap-x snap-mandatory list-none overflow-x-auto overscroll-x-contain p-0 [scrollbar-width:none]"
      >
        {#each slides as slide, at (slide.key)}
          <li
            class="flex size-full shrink-0 snap-center items-center justify-center"
            role="group"
            aria-roledescription="slide"
            aria-label="{at + 1} of {slides.length}"
            inert={at !== index}
          >
            <img
              src={slide.src}
              alt=""
              width={slide.width}
              height={slide.height}
              loading={Math.abs(at - index) > 1 ? "lazy" : "eager"}
              class="max-h-full max-w-full rounded-lg object-contain"
            />
          </li>
        {/each}
      </ul>
      {#if slides.length > 1}
        <Button
          variant="outline"
          size="icon"
          class="absolute top-1/2 left-2 -translate-y-1/2 rounded-full aria-disabled:opacity-50"
          aria-disabled={index === 0}
          onclick={() => go(-1)}
        >
          <Icon name="tabler:chevron-left" size={20} label="Previous picture" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          class="absolute top-1/2 right-2 -translate-y-1/2 rounded-full aria-disabled:opacity-50"
          aria-disabled={index === slides.length - 1}
          onclick={() => go(1)}
        >
          <Icon name="tabler:chevron-right" size={20} label="Next picture" />
        </Button>
      {/if}
    </div>
    {#if slides.length > 1}
      <p class="m-0 text-center text-sm text-muted-foreground" aria-live="polite">{index + 1} of {slides.length}</p>
    {/if}
  </Dialog.Content>
</Dialog.Root>
