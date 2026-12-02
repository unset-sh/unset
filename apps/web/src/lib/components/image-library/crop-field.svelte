<!--
  How one use of a picture is cropped (sh.unset.embed.defs#crop): the whole picture, or a 1:1, 2:1 or 1:2 window the
  member moves by dragging it or with the arrow keys (Shift for bigger steps). The library image itself stays whole, so
  each use (a card's picture, a cover) keeps its own window. `square` offers only a 1:1 window, with the circle a round
  frame shows inside it (the avatar). The picture is drawn on a canvas from its file, the draft's
  own or the library image's: the page's CSP allows no blob: image. A window is exact to the stored file's pixel size
  (crop.ts cropAt), which a draft knows from its answer and a library image from its file.
-->
<script lang="ts">
  import type { Crop } from "#lib/card-board/cards.ts";
  import { type Aspect, ASPECTS, cropAt, type Pixels } from "#lib/image-library/crop.ts";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as ToggleGroup from "@unset-sh/ui/components/ui/toggle-group/index.js";

  let {
    id,
    source,
    crop,
    square = false,
    onchange,
  }: {
    /** The base of the field's ids. */
    id: string;
    /** The picture's file, and the stored file's size when it differs from the file's own (a draft's). */
    source: { readonly file: Blob; readonly pixels?: Pixels } | { readonly src: string };
    crop: Crop | undefined;
    /** Only a square window, which starts in the middle, and its circle. */
    square?: boolean;
    onchange: (crop: Crop | undefined) => void;
  } = $props();

  const NAMES: Record<Aspect | "whole", string> = { whole: "Whole", "1:1": "Square", "2:1": "Wide", "1:2": "Tall" };
  /** Parts of 10000 an arrow key moves the window; Shift moves four times as far. */
  const STEP = 250;

  let canvas = $state<HTMLCanvasElement>();
  let pixels = $state<Pixels | null>(null);
  let failed = $state(false);

  $effect(() => {
    const target = canvas;
    if (target === undefined) return;
    let gone = false;
    const file = "file" in source ? Promise.resolve(source.file) : fetch(source.src).then((r) => r.blob());
    const given = "file" in source ? source.pixels : undefined;
    void file
      .then((blob) => createImageBitmap(blob))
      .then((bitmap) => {
        if (gone) return bitmap.close();
        target.width = bitmap.width;
        target.height = bitmap.height;
        target.getContext("2d")?.drawImage(bitmap, 0, 0);
        pixels = given ?? { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        if (square && crop === undefined) onchange(cropAt("1:1", pixels));
      })
      .catch(() => (failed = !gone));
    return () => {
      gone = true;
    };
  });

  /** The window of `aspect` centred where the current one is, or the picture's middle. */
  function choose(aspect: string) {
    if (pixels === null) return;
    if (!(aspect in ASPECTS)) return onchange(undefined);
    if (crop === undefined) return onchange(cropAt(aspect as Aspect, pixels));
    onchange(cropAt(aspect as Aspect, pixels, crop.x + crop.width / 2, crop.y + crop.height / 2));
  }

  /** The window moved by (dx, dy) parts of 10000, kept inside the picture. */
  function move(dx: number, dy: number) {
    if (crop === undefined || pixels === null) return;
    onchange(cropAt(crop.aspect, pixels, crop.x + crop.width / 2 + dx, crop.y + crop.height / 2 + dy));
  }

  const ARROWS: Record<string, readonly [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  function key(event: KeyboardEvent) {
    const arrow = ARROWS[event.key];
    if (arrow === undefined) return;
    event.preventDefault();
    const step = event.shiftKey ? STEP * 4 : STEP;
    move(arrow[0] * step, arrow[1] * step);
  }

  /** Where the drag last was, in client pixels, while the window is held. */
  let held: { x: number; y: number } | null = null;

  function drag(event: PointerEvent & { currentTarget: HTMLElement }) {
    const frame = event.currentTarget.parentElement?.getBoundingClientRect();
    if (held === null || frame === undefined || frame.width === 0 || frame.height === 0) return;
    const dx = ((event.clientX - held.x) / frame.width) * 10000;
    const dy = ((event.clientY - held.y) / frame.height) * 10000;
    held = { x: event.clientX, y: event.clientY };
    move(dx, dy);
  }

  /** Where the window is, as a screen reader hears it. */
  const placed = $derived(
    crop === undefined
      ? "The whole picture shows."
      : `${NAMES[crop.aspect]} window, ${Math.round(crop.x / 100)}% from the left and ${Math.round(crop.y / 100)}% from the top.`,
  );
</script>

<!-- min-w-0: a form row may shrink below the canvas's own pixel width. -->
<Field.Set class="min-w-0">
  <Field.Legend variant="label">Crop</Field.Legend>
  {#if !square}<ToggleGroup.Root
      type="single"
      variant="outline"
      size="sm"
      spacing={1}
      class="flex-wrap"
      disabled={pixels === null}
      bind:value={() => crop?.aspect ?? "whole", (value) => choose(value)}
    >
      {#each ["whole", ...Object.keys(ASPECTS)] as aspect (aspect)}
        <ToggleGroup.Item value={aspect}
          >{NAMES[aspect as Aspect | "whole"]}{aspect === "whole" ? "" : ` ${aspect}`}</ToggleGroup.Item
        >
      {/each}
    </ToggleGroup.Root>{/if}
  {#if failed}
    <Field.Description>The picture could not be drawn here, so it shows whole.</Field.Description>
  {:else}
    <div class="relative w-fit max-w-full overflow-hidden rounded-sm">
      <canvas bind:this={canvas} class="block h-auto max-h-64 max-w-full" aria-hidden="true"></canvas>
      {#if crop !== undefined}
        <button
          type="button"
          aria-roledescription="crop window"
          aria-label="Crop window. Arrow keys move it."
          aria-describedby="{id}-crop-place"
          class="absolute block cursor-move touch-none outline-2 -outline-offset-2 outline-white focus-visible:outline-ring"
          style:left="{crop.x / 100}%"
          style:top="{crop.y / 100}%"
          style:width="{crop.width / 100}%"
          style:height="{crop.height / 100}%"
          onkeydown={key}
          onpointerdown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            held = { x: event.clientX, y: event.clientY };
          }}
          onpointermove={drag}
          onpointerup={() => (held = null)}
          onpointercancel={() => (held = null)}
          ><!-- The dim around the window, apart from the button, whose focus style replaces its own shadow. -->
          <span class="pointer-events-none absolute inset-0 shadow-[0_0_0_100vmax] shadow-black/50"
          ></span>{#if square}<span
              class="pointer-events-none absolute inset-0 rounded-full outline-2 outline-white/80 outline-dashed"
            ></span>{/if}</button
        >
      {/if}
    </div>
    <Field.Description id="{id}-crop-place" aria-live="polite">{placed}</Field.Description>
  {/if}
</Field.Set>
