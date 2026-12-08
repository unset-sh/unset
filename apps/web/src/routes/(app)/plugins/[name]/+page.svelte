<script lang="ts">
  // A plugin's page: its own UI in a sandboxed frame with no origin and no network. The frame asks this page to run
  // the plugin's backend by postMessage; this page sends that through the `invoke` action and posts the outcome back.
  // Only messages from this frame's window are read. The result echoes the message's `id`, so the frame can tell which
  // of its requests it answers. A session that ended sends the member to sign in again, as any form would.
  // The frame loads only once this page listens, so a press in a frame that shows before hydration is not lost.
  import { onMount } from "svelte";
  import { applyAction, deserialize } from "$app/forms";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  let frame: HTMLIFrameElement | undefined = $state();
  let listening = $state(false);
  onMount(() => {
    listening = true;
  });

  async function onMessage(event: MessageEvent) {
    if (frame === undefined || event.source !== frame.contentWindow) return;
    const message = event.data as { type?: unknown; id?: unknown; input?: unknown } | null;
    if (message?.type !== "invoke") return;
    const body = new FormData();
    body.set("input", JSON.stringify(message.input ?? null));
    let outcome: unknown = { ok: false, error: "unavailable" };
    try {
      const response = await fetch("?/invoke", { method: "POST", body, headers: { "x-sveltekit-action": "true" } });
      const result = deserialize(await response.text());
      if (result.type === "redirect") return await applyAction(result);
      if (result.type === "success" && result.data !== undefined && "outcome" in result.data)
        outcome = result.data.outcome;
    } catch {
      // A network failure, or the gate's plain-text 413, 429 or 503 that `deserialize` cannot read: unavailable.
    }
    // The frame has an opaque origin, so no target origin can name it; the source check above found it.
    frame.contentWindow?.postMessage({ type: "result", id: message.id, outcome }, "*");
  }
</script>

<svelte:window onmessage={onMessage} />
<svelte:head><title>{data.title} · Unset</title></svelte:head>

<section class="flex w-full flex-col gap-3" aria-labelledby="plugin-title">
  <div class="flex items-baseline justify-between gap-2">
    <h2 id="plugin-title" class="text-lg font-medium">{data.title}</h2>
    <a class="text-sm underline" href={resolve("/(app)/settings/plugins")}>Permissions</a>
  </div>
  {#if data.notAllowed.length > 0}
    <Alert.Root>
      <Alert.Title>{data.title} asks for permissions you have not allowed</Alert.Title>
      <Alert.Description>
        <ul class="list-disc ps-4">
          {#each data.notAllowed as consent (consent)}<li>{consent}</li>{/each}
        </ul>
        <p>
          Until you allow them, it cannot do these.
          <a class="underline" href={resolve("/(app)/settings/plugins")}>Review permissions</a>
        </p>
      </Alert.Description>
    </Alert.Root>
  {/if}
  <iframe
    bind:this={frame}
    title="{data.title} plugin"
    src={listening ? resolve("/(app)/plugins/[name]/frame/[ui]", { name: data.name, ui: data.ui }) : undefined}
    sandbox="allow-scripts"
    class="h-96 w-full rounded-md border"
  ></iframe>
</section>
