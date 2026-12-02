<!--
  Change the member's avatar: pick a picture, choose its square (avatar-crop.svelte), which is cut from it in the
  browser and goes up as a picture draft (POST /me/images, without its metadata) and then becomes the avatar
  (POST /me/avatar), shown in every frame, round or square; or go back to the generated avatar.
  Used in the profile editor's About panel and in Settings › Profile. It needs the page's script.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import type { Crop } from "#lib/card-board/cards.ts";
  import { cropFile } from "#lib/image-library/crop.ts";
  import { PICTURE_TYPES, uploadPicture } from "#lib/image-library/upload.ts";
  import { MAX_PICTURE_BYTES } from "#lib/image-library/picture-limit.ts";
  import AvatarCrop from "./avatar-crop.svelte";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";

  /** `chosen`: whether the member has a picture of their own now, so going back is offered. */
  let { chosen }: { chosen: boolean } = $props();

  let input = $state<HTMLInputElement>();
  /** "Change picture", which gets focus back when the square dialog closes: it stays focusable while busy. */
  let trigger = $state<HTMLButtonElement | null>(null);
  let busy = $state(false);
  let status = $state("");

  async function choose(draft: string | null) {
    const body = new FormData();
    if (draft !== null) body.append("draft", draft);
    const response = await fetch(resolve("/(app)/me/avatar"), { method: "POST", body, redirect: "manual" }).catch(
      () => null,
    );
    if (response?.status === 204) {
      status = draft === null ? "Your generated avatar is back." : "Your new picture is your avatar.";
      await invalidateAll();
      return;
    }
    const code = response === null ? "" : (await response.text().catch(() => "")).trim();
    status = messageOf(isErrorCode(code) ? code : "picture.unavailable");
  }

  /** The picture whose square is being chosen. */
  let cropping = $state<File | null>(null);

  /** Opens the square for a picked file of a format backend takes; the canvas would flatten any other. */
  function picked() {
    const file = input?.files?.[0];
    if (input !== undefined) input.value = "";
    if (file === undefined) return;
    if (!PICTURE_TYPES.split(",").includes(file.type)) status = messageOf("picture.unsupported");
    else if (file.size > MAX_PICTURE_BYTES) status = messageOf("picture.too_large");
    else cropping = file;
  }

  /** Closes the square dialog and puts focus back on "Change picture". */
  async function close() {
    cropping = null;
    await tick();
    trigger?.focus();
  }

  async function use(file: File, crop: Crop) {
    busy = true;
    void close();
    status = "Adding your picture…";
    const square = await cropFile(file, crop).catch(() => null);
    if (square === null) {
      status = messageOf("picture.unreadable");
      busy = false;
      return;
    }
    const uploaded = await uploadPicture(square, resolve("/(app)/me/images"));
    if (uploaded.ok) await choose(uploaded.draft);
    else status = uploaded.message;
    busy = false;
  }

  async function reset() {
    busy = true;
    await choose(null);
    busy = false;
  }
</script>

<div class="flex flex-wrap items-center gap-2">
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
    bind:ref={trigger}
    type="button"
    variant="outline"
    size="sm"
    aria-disabled={busy}
    onclick={() => !busy && input?.click()}>Change picture</Button
  >
  {#if chosen}
    <Button type="button" variant="ghost" size="sm" disabled={busy} onclick={reset}>Use generated avatar</Button>
  {/if}
  <p class="text-muted-foreground w-full text-sm" role="status">{status}</p>
</div>

{#if cropping !== null}
  {@const file = cropping}
  <AvatarCrop {file} onuse={(crop) => use(file, crop)} oncancel={close} />
{/if}
