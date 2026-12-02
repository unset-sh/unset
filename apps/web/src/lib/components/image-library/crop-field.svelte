<!--
  How one use of a picture is cropped (sh.unset.embed.defs#crop): a 1:1, 2:1 or 1:2 window, never the whole picture.
  The member moves it by dragging it, tapping where it should be centred, the arrow keys (Shift for bigger steps) or
  the Move buttons, and zooms it with the wheel, a pinch, + and − or the Zoom buttons; every one has a button, so a
  single pointer and a keyboard each do all of it. The library image itself stays whole, so each use (a card's
  picture, a cover) keeps its own window. `square` offers only a 1:1 window, with the circle a round frame shows
  inside it (the avatar). The picture is drawn on a canvas from its file, the draft's own or the library image's (the
  page's CSP allows no blob: image), at most PREVIEW px a side whatever the file's size, so a large photo neither
  passes a phone's canvas limit nor repaints at full size. A window keeps its aspect in the stored file's pixels
  (crop.ts cropAt), which a draft knows from its answer and a library image from its file.
-->
<script lang="ts">
  import type { Crop } from "#lib/card-board/cards.ts";
  import { type Aspect, ASPECTS, centreOf, cropAt, MAX_ZOOM, type Pixels, zoomOf } from "#lib/image-library/crop.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as ToggleGroup from "@unset-sh/ui/components/ui/toggle-group/index.js";
  import type { Attachment } from "svelte/attachments";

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
    /** The window as it stands; undefined until one is chosen, which this field does once the picture is drawn. */
    crop: Crop | undefined;
    /** Only a square window, and its circle. */
    square?: boolean;
    onchange: (crop: Crop) => void;
  } = $props();

  const NAMES: Record<Aspect, string> = { "1:1": "Square", "2:1": "Wide", "1:2": "Tall" };
  /** Parts of 10000 a move goes; Shift moves four times as far. */
  const STEP = 250;
  /** How much one zoom step multiplies the zoom by. */
  const ZOOM_STEP = 1.25;
  /** The preview canvas's longest side, in canvas pixels: twice what the field ever shows. */
  const PREVIEW = 1024;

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
      .then((blob) => createImageBitmap(blob, { imageOrientation: "from-image" }))
      .then((bitmap) => {
        if (gone) return bitmap.close();
        const scale = Math.min(1, PREVIEW / Math.max(bitmap.width, bitmap.height));
        target.width = Math.max(1, Math.round(bitmap.width * scale));
        target.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = target.getContext("2d");
        if (context === null) throw new Error("no 2d canvas");
        context.drawImage(bitmap, 0, 0, target.width, target.height);
        const drawn = given ?? { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        pixels = drawn;
        if (crop === undefined) {
          const first = cropAt("1:1", drawn);
          if (first === undefined) failed = true;
          else onchange(first);
        }
      })
      .catch(() => (failed = !gone));
    return () => {
      gone = true;
    };
  });

  /** The window of `aspect` at `centre` and `zoom`, which default to the current window's. */
  function place(change: { aspect?: Aspect; x?: number; y?: number; zoom?: number }) {
    if (pixels === null || crop === undefined) return;
    const at = centreOf(crop);
    const next = cropAt(change.aspect ?? crop.aspect, pixels, {
      x: change.x ?? at.x,
      y: change.y ?? at.y,
      zoom: change.zoom ?? zoomOf(crop, pixels),
    });
    if (next !== undefined) onchange(next);
  }

  /** The window moved by (dx, dy) parts of 10000, kept inside the picture. */
  function move(dx: number, dy: number) {
    if (crop === undefined) return;
    const at = centreOf(crop);
    place({ x: at.x + dx, y: at.y + dy });
  }

  /** The window zoomed by `factor` about its centre, from the whole of its aspect to MAX_ZOOM. */
  function zoomBy(factor: number) {
    if (crop === undefined || pixels === null) return;
    place({ zoom: zoomOf(crop, pixels) * factor });
  }

  const zoom = $derived(crop === undefined || pixels === null ? 1 : zoomOf(crop, pixels));

  /** What a screen reader hears after a change: set when a move or zoom ends, not on every step of a drag. */
  let said = $state("");
  const placed = $derived.by(() => {
    if (crop === undefined) return "";
    const at = centreOf(crop);
    const times = zoom < 1.05 ? "not zoomed" : `zoomed ${zoom.toFixed(1)} times`;
    return `${NAMES[crop.aspect]} window, ${times}, centred ${Math.round(at.x / 100)}% across and ${Math.round(at.y / 100)}% down.`;
  });
  const announce = () => (said = placed);

  const ARROWS: Record<string, readonly [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  function key(event: KeyboardEvent) {
    const arrow = ARROWS[event.key];
    if (arrow !== undefined) {
      const step = event.shiftKey ? STEP * 4 : STEP;
      move(arrow[0] * step, arrow[1] * step);
    } else if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / ZOOM_STEP);
    else if (event.key === "Home") place({ x: 5000, y: 5000 });
    else return;
    event.preventDefault();
  }

  /** The pointers on the picture, in client pixels, while held. One drags the window; two pinch its zoom. */
  /** Not state: nothing draws from it. */
  let pointers: Record<number, { x: number; y: number }> = {};
  const held = () => Object.values(pointers);
  let pinch: { distance: number; zoom: number } | null = null;

  const spread = () => {
    const [a, b] = held();
    return a === undefined || b === undefined ? 0 : Math.hypot(a.x - b.x, a.y - b.y);
  };

  /** Where (clientX, clientY) is on the picture, in parts of 10000. */
  function partsAt(frame: HTMLElement, clientX: number, clientY: number) {
    const box = frame.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return undefined;
    return { x: ((clientX - box.left) / box.width) * 10000, y: ((clientY - box.top) / box.height) * 10000 };
  }

  function down(event: PointerEvent & { currentTarget: HTMLElement }) {
    if (crop === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers = { ...pointers, [event.pointerId]: { x: event.clientX, y: event.clientY } };
    if (held().length === 2) pinch = { distance: spread(), zoom };
    // A press outside the window centres it there, then drags it from there.
    else if (!(event.target instanceof Element && event.target.closest("[data-crop-window]"))) {
      const at = partsAt(event.currentTarget, event.clientX, event.clientY);
      if (at !== undefined) place(at);
    }
  }

  function drag(event: PointerEvent & { currentTarget: HTMLElement }) {
    const last = pointers[event.pointerId];
    if (last === undefined) return;
    pointers = { ...pointers, [event.pointerId]: { x: event.clientX, y: event.clientY } };
    if (pinch !== null) {
      if (pinch.distance > 0) place({ zoom: (pinch.zoom * spread()) / pinch.distance });
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    move(((event.clientX - last.x) / box.width) * 10000, ((event.clientY - last.y) / box.height) * 10000);
  }

  function up(event: PointerEvent) {
    if (pointers[event.pointerId] === undefined) return;
    const { [event.pointerId]: _gone, ...rest } = pointers;
    pointers = rest;
    if (held().length < 2) pinch = null;
    if (held().length === 0) announce();
  }

  /** The wheel zooms the window; a listener that is not passive, so the page does not scroll as well. */
  const wheel: Attachment<HTMLElement> = (frame) => {
    const zoomWith = (event: WheelEvent) => {
      if (crop === undefined) return;
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
      announce();
    };
    frame.addEventListener("wheel", zoomWith, { passive: false });
    return () => frame.removeEventListener("wheel", zoomWith);
  };

  /** The dim outside the window and the window's edge, in parts of 10000 (the picture stretched to 10000 square). */
  const hole = $derived(crop === undefined ? "" : `M${crop.x} ${crop.y}h${crop.width}v${crop.height}h${-crop.width}Z`);

  const MOVES = [
    { label: "Move left", icon: "tabler:arrow-left", dx: -STEP, dy: 0 },
    { label: "Move up", icon: "tabler:arrow-up", dx: 0, dy: -STEP },
    { label: "Move down", icon: "tabler:arrow-down", dx: 0, dy: STEP },
    { label: "Move right", icon: "tabler:arrow-right", dx: STEP, dy: 0 },
  ] as const;
</script>

<Field.Set>
  <Field.Legend variant="label">Crop</Field.Legend>
  {#if !square}<ToggleGroup.Root
      type="single"
      variant="outline"
      size="sm"
      spacing={1}
      class="flex-wrap"
      disabled={pixels === null}
      bind:value={() => crop?.aspect ?? "", (value) => value in ASPECTS && place({ aspect: value as Aspect })}
    >
      {#each Object.keys(ASPECTS) as aspect (aspect)}
        <ToggleGroup.Item value={aspect}>{NAMES[aspect as Aspect]} {aspect}</ToggleGroup.Item>
      {/each}
    </ToggleGroup.Root>{/if}
  {#if failed}
    <Field.Description
      >The picture could not be drawn here, so its crop can't be chosen. Try another picture.</Field.Description
    >
  {:else}
    <!-- Pointer only: the window button and the Move and Zoom buttons below do all of this from the keyboard. -->
    <div
      role="presentation"
      class="relative w-fit max-w-full touch-none overflow-hidden rounded-sm select-none"
      onpointerdown={down}
      onpointermove={drag}
      onpointerup={up}
      onpointercancel={up}
      {@attach wheel}
    >
      <canvas bind:this={canvas} class="block h-auto max-h-64 max-w-full" aria-hidden="true"></canvas>
      {#if crop !== undefined}
        <svg
          class="pointer-events-none absolute inset-0 size-full"
          viewBox="0 0 10000 10000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M0 0H10000V10000H0Z{hole}" fill-rule="evenodd" class="fill-black/50" />
          <path d={hole} fill="none" vector-effect="non-scaling-stroke" class="stroke-white stroke-2" />
          {#if square}
            <ellipse
              cx={crop.x + crop.width / 2}
              cy={crop.y + crop.height / 2}
              rx={crop.width / 2}
              ry={crop.height / 2}
              fill="none"
              vector-effect="non-scaling-stroke"
              class="stroke-white stroke-2 [stroke-dasharray:6_4]"
            />
          {/if}
        </svg>
        <button
          type="button"
          data-crop-window
          aria-label="Crop window"
          aria-describedby="{id}-crop-keys"
          class="absolute block cursor-move"
          style:left="{crop.x / 100}%"
          style:top="{crop.y / 100}%"
          style:width="{crop.width / 100}%"
          style:height="{crop.height / 100}%"
          onkeydown={key}
          onkeyup={(event) => (event.key in ARROWS || "+=-_".includes(event.key) || event.key === "Home") && announce()}
        ></button>
      {/if}
    </div>
    <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Move and zoom the crop window">
      {#each MOVES as step (step.label)}
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          disabled={crop === undefined}
          onclick={() => (move(step.dx, step.dy), announce())}
          ><Icon name={step.icon} size={16} label={step.label} /></Button
        >
      {/each}
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={crop === undefined || zoom <= 1}
        onclick={() => (zoomBy(1 / ZOOM_STEP), announce())}
        ><Icon name="tabler:zoom-out" size={16} label="Zoom out" /></Button
      >
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={crop === undefined || zoom >= MAX_ZOOM - 0.01}
        onclick={() => (zoomBy(ZOOM_STEP), announce())}><Icon name="tabler:zoom-in" size={16} label="Zoom in" /></Button
      >
    </div>
    <Field.Description id="{id}-crop-keys"
      >Drag the window or tap where it should go. With the keyboard, arrow keys move it, Shift moves it further, and +
      and − zoom.</Field.Description
    >
    <p class="sr-only" role="status">{said}</p>
  {/if}
</Field.Set>
