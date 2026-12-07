<script lang="ts">
  // A plugin's page: its own UI in a sandboxed frame with no origin and no network. The frame asks this page to run
  // the plugin's backend by postMessage; this page sends that through the `invoke` action and posts the outcome back.
  // Only messages from this frame's window are read.
  import { deserialize } from "$app/forms";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  let frame: HTMLIFrameElement | undefined = $state();

  async function onMessage(event: MessageEvent) {
    if (frame === undefined || event.source !== frame.contentWindow) return;
    const message = event.data as { type?: unknown; input?: unknown } | null;
    if (message?.type !== "invoke") return;
    const body = new FormData();
    body.set("input", JSON.stringify(message.input ?? null));
    const response = await fetch("?/invoke", { method: "POST", body, headers: { "x-sveltekit-action": "true" } });
    const result = deserialize(await response.text());
    const outcome =
      result.type === "success" && result.data !== undefined && "outcome" in result.data
        ? result.data.outcome
        : { ok: false, error: "unavailable" };
    // The frame has an opaque origin, so no target origin can name it; the source check above found it.
    frame.contentWindow?.postMessage({ type: "result", outcome }, "*");
  }
</script>

<svelte:window onmessage={onMessage} />
<svelte:head><title>{data.title} · Unset</title></svelte:head>

<section class="flex w-full flex-col gap-3" aria-labelledby="plugin-title">
  <div class="flex items-baseline justify-between gap-2">
    <h2 id="plugin-title" class="text-lg font-medium">{data.title}</h2>
    <a class="text-sm underline" href={resolve("/(app)/settings/plugins")}>Permissions</a>
  </div>
  <iframe
    bind:this={frame}
    title="{data.title} plugin"
    src={resolve("/(app)/plugins/[name]/frame", { name: data.name })}
    sandbox="allow-scripts"
    class="h-96 w-full rounded-md border"
  ></iframe>
</section>
