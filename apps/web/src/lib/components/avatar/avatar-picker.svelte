<!--
  Change the member's avatar: Choose picture opens a dialog with a round live preview, moved by dragging or the arrow
  keys and zoomed by a slider. Save cuts the square in the browser (crop.ts cropFile), sends it as a picture draft
  (POST /me/images) and sets it as the avatar (POST /me/avatar); the old avatar stays until a save succeeds. Needs script.
  A profile, or community, changed elsewhere since the page read it (`version`) is shown first, and only the next save changes it.
  Given `picture` (a library image's URL), it opens the editor on that picture instead of a file. Given `community` (its
  DID, handle and name), it changes that community's avatar (POST /communities/<handle>/avatar) instead of the member's.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { tick } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import type { Crop } from "#lib/card-board/cards.ts";
  import { centreOf, cropAt, cropFile, MAX_ZOOM, type Pixels, zoomOf } from "#lib/image-library/crop.ts";
  import { PICTURE_TYPES, uploadPicture } from "#lib/image-library/upload.ts";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";

  /** `chosen`: whether a picture of its own is the avatar now, so going back is offered. */
  let {
    chosen,
    version,
    picture,
    community,
  }: {
    chosen: boolean;
    /**
     * The version this page shows of the record holding the avatar, the member's profile or the community's about;
     * absent when it could not be read.
     */
    version?: string | undefined;
    picture?: string;
    community?: { readonly did: string; readonly handle: string; readonly name: string };
  } = $props();
  const endpoint = $derived(
    community === undefined
      ? resolve("/(app)/me/avatar")
      : `${resolve("/(app)/communities/[actor=actor]/avatar", { actor: community.handle })}?community=${community.did}`,
  );
  const whose = $derived(community === undefined ? "your" : `${community.name}'s`);

  /** The preview's side in CSS pixels; the canvas holds twice that for sharp screens. */
  const SIDE = 192;
  /** The side the avatar is sent at: an avatar never shows larger, and a small file passes the worker easily. */
  const AVATAR_SIDE = 1024;
  /** Parts of 10000 an arrow key moves the picture; Shift moves four times as far. */
  const STEP = 250;
  const ZOOM_STEP = 1.25;

  let input = $state<HTMLInputElement>();
  let chooser = $state<HTMLButtonElement | null>(null);
  let canvas = $state<HTMLCanvasElement>();
  let preview = $state<HTMLButtonElement>();
  let busy = $state(false);
  let status = $state("");

  /** The picture being edited, its size, a small copy to draw, and the square chosen on it. */
  let editing = $state<{ file: File; pixels: Pixels; preview: ImageBitmap } | null>(null);
  let crop = $state<Crop | undefined>(undefined);
  /** The version the picture being edited is chosen over: the page's when editing starts, or once it showed a conflict. */
  let over: string | undefined;
  const zoom = $derived(editing === null || crop === undefined ? 1 : zoomOf(crop, editing.pixels));

  async function choose(draft: string | null, cid: string | undefined): Promise<boolean> {
    const body = new FormData();
    if (draft !== null) body.append("draft", draft);
    if (cid !== undefined) body.append("cid", cid);
    const response = await fetch(asOpened(endpoint), { method: "POST", body, redirect: "manual" }).catch(() => null);
    if (response?.status === 204) {
      status =
        community === undefined
          ? draft === null
            ? "Your generated avatar is back."
            : "Your new picture is your avatar."
          : draft === null
            ? `${community.name}'s generated avatar is back.`
            : `The new picture is ${community.name}'s avatar.`;
      await refreshAll();
      return true;
    }
    // Without a session the gate redirects to /login, which a manual-redirect fetch sees as an opaque redirect.
    const code =
      response === null
        ? ""
        : response.type === "opaqueredirect"
          ? "login.session_ended"
          : (await response.text().catch(() => "")).trim();
    if (code === "profile.conflict") {
      await refreshAll();
      status =
        community === undefined
          ? "Your profile changed somewhere else, so your avatar was not saved. This page shows your profile as it is now. Try again to change your avatar."
          : `${community.name} changed somewhere else, so its avatar was not saved. This page shows it as it is now. Try again to change its avatar.`;
      await tick();
      over = version;
      return false;
    }
    status = messageOf(isErrorCode(code) ? code : "picture.unavailable");
    return false;
  }

  /** Opens the editor on a picked file of a format backend takes; any size, since Save sends a small copy. */
  async function picked() {
    const file = input?.files?.[0];
    if (input !== undefined) input.value = "";
    if (editing === null) over = version;
    if (file !== undefined) await edit(file);
  }

  /** Opens the editor on the library picture `picture` names, fetched as the WebP file it is. */
  async function fetched() {
    if (picture === undefined) return;
    over = version;
    status = "Opening the picture…";
    const response = await fetch(picture).catch(() => null);
    const blob = response?.ok === true ? await response.blob().catch(() => null) : null;
    if (blob === null) {
      status = messageOf("picture.unavailable");
      return;
    }
    await edit(new File([blob], "picture.webp", { type: "image/webp" }));
  }

  async function edit(file: File) {
    if (!PICTURE_TYPES.split(",").includes(file.type)) {
      status = messageOf("picture.unsupported");
      return;
    }
    status = "Opening the picture…";
    const opened = await open(file).catch(() => null);
    if (opened === null) {
      status = messageOf("picture.unreadable");
      return;
    }
    stop();
    editing = opened;
    crop = cropAt("1:1", opened.pixels);
    status = "";
    await tick();
    preview?.focus();
  }

  /** The file's upright size, and a copy at most twice the preview's size, so a large photo draws quickly. */
  async function open(file: File) {
    const whole = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const pixels = { width: whole.width, height: whole.height };
      const scale = Math.min(1, (SIDE * 2 * MAX_ZOOM) / Math.min(pixels.width, pixels.height));
      const preview = await createImageBitmap(whole, {
        resizeWidth: Math.max(1, Math.round(pixels.width * scale)),
        resizeHeight: Math.max(1, Math.round(pixels.height * scale)),
        resizeQuality: "high",
      });
      return { file, pixels, preview };
    } finally {
      whole.close();
    }
  }

  /** Draws the chosen square of the picture into the round preview. */
  $effect(() => {
    if (canvas === undefined || editing === null || crop === undefined) return;
    const { preview } = editing;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const sx = (crop.x / 10000) * preview.width;
    const sy = (crop.y / 10000) * preview.height;
    const sw = (crop.width / 10000) * preview.width;
    const sh = (crop.height / 10000) * preview.height;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(preview, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  });

  function place(change: { x?: number; y?: number; zoom?: number }) {
    if (editing === null || crop === undefined) return;
    const at = centreOf(crop);
    crop =
      cropAt("1:1", editing.pixels, { x: change.x ?? at.x, y: change.y ?? at.y, zoom: change.zoom ?? zoom }) ?? crop;
  }

  /** The picture moved by (dx, dy) of the preview's own size: the square goes the other way. */
  function slide(dx: number, dy: number) {
    if (crop === undefined) return;
    const at = centreOf(crop);
    place({ x: at.x - dx * crop.width, y: at.y - dy * crop.height });
  }

  const ARROWS: Record<string, readonly [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  function key(event: KeyboardEvent) {
    const arrow = ARROWS[event.key];
    if (arrow !== undefined && crop !== undefined) {
      const step = (event.shiftKey ? STEP * 4 : STEP) / crop.width;
      slide(arrow[0] * step, arrow[1] * step);
    } else if (event.key === "+" || event.key === "=") place({ zoom: zoom * ZOOM_STEP });
    else if (event.key === "-" || event.key === "_") place({ zoom: zoom / ZOOM_STEP });
    else return;
    event.preventDefault();
  }

  /** Where the drag last was, in client pixels. */
  let held: { x: number; y: number } | null = null;

  function down(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
    event.currentTarget.setPointerCapture(event.pointerId);
    held = { x: event.clientX, y: event.clientY };
  }

  function drag(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
    if (held === null) return;
    const side = event.currentTarget.getBoundingClientRect().width;
    if (side > 0) slide((event.clientX - held.x) / side, (event.clientY - held.y) / side);
    held = { x: event.clientX, y: event.clientY };
  }

  /** The wheel zooms; a listener that is not passive, so the page does not scroll as well. */
  const wheel: Attachment<HTMLElement> = (target) => {
    const zoomWith = (event: WheelEvent) => {
      event.preventDefault();
      place({ zoom: event.deltaY < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP });
    };
    target.addEventListener("wheel", zoomWith, { passive: false });
    return () => target.removeEventListener("wheel", zoomWith);
  };

  $effect(() => () => editing?.preview.close());

  /** Leaves the editor, freeing its picture. */
  function stop() {
    editing?.preview.close();
    editing = null;
    crop = undefined;
  }

  async function cancel() {
    stop();
    status = "";
    await tick();
    chooser?.focus();
  }

  async function save() {
    if (editing === null || crop === undefined || busy) return;
    busy = true;
    status = "Preparing the picture…";
    const square = await cropFile(editing.file, crop, AVATAR_SIDE).catch(() => null);
    if (square === null) {
      status = messageOf("picture.unreadable");
      busy = false;
      return;
    }
    status = `Saving ${whose} avatar…`;
    const uploaded = await uploadPicture(square, asOpened(resolve("/(app)/me/images")));
    if (!uploaded.ok) status = uploaded.message;
    else if (await choose(uploaded.draft, over)) {
      stop();
      await tick();
      chooser?.focus();
    }
    busy = false;
  }

  async function reset() {
    busy = true;
    try {
      await choose(null, version);
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex w-full flex-wrap items-center gap-2">
  <input
    bind:this={input}
    type="file"
    accept={PICTURE_TYPES}
    class="sr-only"
    tabindex={-1}
    aria-hidden="true"
    onchange={picked}
  />
  <Button
    bind:ref={chooser}
    type="button"
    variant="outline"
    size="sm"
    aria-disabled={busy}
    onclick={() => !busy && (picture === undefined ? input?.click() : fetched())}
    >{picture === undefined ? "Choose picture" : "Use as avatar"}</Button
  >
  {#if chosen && picture === undefined}
    <Button type="button" variant="ghost" size="sm" disabled={busy} onclick={reset}>Remove picture</Button>
  {/if}
  {#if editing === null}<p class="text-muted-foreground w-full text-sm" role="status">{status}</p>{/if}
  <noscript
    ><p class="text-muted-foreground w-full text-sm">Changing {whose} avatar needs JavaScript turned on.</p></noscript
  >
</div>

<Dialog.Root open={editing !== null} onOpenChange={(open) => !open && !busy && cancel()}>
  <Dialog.Content
    class="sm:max-w-sm"
    onOpenAutoFocus={(event) => {
      event.preventDefault();
      preview?.focus();
    }}
    onCloseAutoFocus={(event) => {
      event.preventDefault();
      chooser?.focus();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>{community === undefined ? "Your avatar" : `${community.name}'s avatar`}</Dialog.Title>
      <Dialog.Description>Drag the picture or use the arrow keys to place it, and zoom to fit.</Dialog.Description>
    </Dialog.Header>
    <div class="grid justify-items-center gap-3">
      <button
        bind:this={preview}
        type="button"
        aria-label="The new avatar. Drag or use the arrow keys to move the picture; + and − zoom."
        class="focus-visible:ring-ring block cursor-move touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
        onkeydown={key}
        onpointerdown={down}
        onpointermove={drag}
        onpointerup={() => (held = null)}
        onpointercancel={() => (held = null)}
        {@attach wheel}
        ><canvas
          bind:this={canvas}
          width={SIDE * 2}
          height={SIDE * 2}
          class="block rounded-full"
          style:width="{SIDE}px"
          style:height="{SIDE}px"
        ></canvas></button
      >
      <label class="grid w-full gap-1 text-sm">
        <span>Zoom</span>
        <input
          type="range"
          min="1"
          max={MAX_ZOOM}
          step="0.01"
          value={zoom}
          disabled={busy}
          oninput={(event) => place({ zoom: Number(event.currentTarget.value) })}
        />
      </label>
      <p class="text-muted-foreground min-h-5 w-full text-sm" role="status">{status}</p>
    </div>
    <Dialog.Footer class="sm:justify-between">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onclick={() => input?.click()}
        >Choose another</Button
      >
      <div class="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onclick={cancel}>Cancel</Button>
        <Button type="button" size="sm" disabled={busy} onclick={save}>Save</Button>
      </div>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
