<!--
  Change the member's avatar: pick a picture, which goes up as a picture draft (POST /me/images, without its
  metadata) and then becomes the avatar (POST /me/avatar), shown in every frame; or go back to the generated avatar.
  Used in the profile editor's About panel and in Settings › Profile. It needs the page's script.
-->
<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { PICTURE_TYPES, uploadPicture } from "#lib/image-library/upload.ts";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";

  /** `chosen`: whether the member has a picture of their own now, so going back is offered. */
  let { chosen }: { chosen: boolean } = $props();

  let input = $state<HTMLInputElement>();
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

  async function picked() {
    const file = input?.files?.[0];
    if (file === undefined) return;
    busy = true;
    status = "Adding your picture…";
    const uploaded = await uploadPicture(file, resolve("/(app)/me/images"));
    if (uploaded.ok) await choose(uploaded.draft);
    else status = uploaded.message;
    busy = false;
    if (input !== undefined) input.value = "";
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
  <Button type="button" variant="outline" size="sm" disabled={busy} onclick={() => input?.click()}
    >Change picture</Button
  >
  {#if chosen}
    <Button type="button" variant="ghost" size="sm" disabled={busy} onclick={reset}>Use generated avatar</Button>
  {/if}
  <p class="text-muted-foreground w-full text-sm" role="status">{status}</p>
</div>
