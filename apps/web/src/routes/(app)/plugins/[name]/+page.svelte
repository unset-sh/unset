<script lang="ts">
  // A plugin's page: its UI in a sandboxed frame with no origin and no network. Each time the frame loads, this page
  // hands it one end of a private channel; the frame asks for backend runs over it, and the page sends each through
  // the `invoke` action and answers on the same channel with the request's `id`.
  import { onMount } from "svelte";
  import { applyAction, deserialize } from "$app/forms";
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import PluginSettingsForm from "#lib/components/plugins/plugin-settings-form.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  let frame: HTMLIFrameElement | undefined = $state();
  let listening = $state(false);
  let port: MessagePort | undefined;
  onMount(() => {
    listening = true;
    return () => port?.close();
  });

  function connect() {
    port?.close();
    const channel = new MessageChannel();
    const own = channel.port1;
    own.onmessage = (event) => void answer(own, event);
    port = own;
    // The frame has an opaque origin, so no target origin can name it; the message carries only the port.
    frame?.contentWindow?.postMessage({ type: "port" }, "*", [channel.port2]);
  }

  async function answer(own: MessagePort, event: MessageEvent) {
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
    own.postMessage({ type: "result", id: message.id, outcome });
    // A run may have sent the member a notice; the bell reads the inbox again rather than waiting out its minute.
    void invalidate("app:bell");
  }
</script>

<svelte:head><title>{data.title} · unset</title></svelte:head>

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
  {#if data.settings === null}
    <LoadProblem title="This plugin's options couldn't be loaded" />
  {:else if data.settings.length > 0}
    <PluginSettingsForm
      title={data.title}
      settings={data.settings}
      values={data.values}
      saved={form !== null && "settingsSaved" in form}
      error={(form !== null && "settingsError" in form ? form.settingsError : null) ?? null}
    />
  {/if}
  <iframe
    bind:this={frame}
    title="{data.title} plugin"
    src={listening
      ? `${resolve("/(app)/plugins/[name]/frame/[ui]", { name: data.name, ui: data.ui })}${data.at === null ? "" : `#${data.at}`}`
      : undefined}
    sandbox="allow-scripts"
    onload={connect}
    class="h-96 w-full rounded-md border"
  ></iframe>
</section>
