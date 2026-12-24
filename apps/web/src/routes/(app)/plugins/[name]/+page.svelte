<script lang="ts">
  // A plugin's page: its UI in a sandboxed frame with no origin (lib/plugins/plugin-frame.svelte). The frame asks for
  // backend runs over the channel it was given, and this page sends each through the `invoke` action.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { applyAction, deserialize } from "$app/forms";
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import PluginSettingsForm from "#lib/plugins/plugin-settings-form.svelte";
  import PluginFrame from "#lib/plugins/plugin-frame.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  /** Why the options were not saved; `error` is the gate's, which refused the form before the action, as too large. */
  const settingsError = $derived.by(() => {
    if (form === null) return null;
    return ("settingsError" in form ? form.settingsError : "error" in form ? form.error : null) ?? null;
  });
  /** Why the plugin shown runs no more: it is no longer the one installed. */
  let changed = $state<string>();
  /** The frame's address, without `opened`: another one is a new opening of a plugin's page. */
  const src = $derived(
    `${resolve("/(app)/plugins/[name]/wrapper/[ui]", { name: data.name, ui: data.ui })}${data.at === null ? "" : `?${new URLSearchParams({ at: data.at })}`}`,
  );

  async function invoke(input: unknown, opened: string): Promise<{ outcome: unknown } | undefined> {
    const body = new FormData();
    body.set("opened", opened);
    body.set("input", JSON.stringify(input));
    let outcome: unknown = { ok: false, error: "unavailable" };
    try {
      const response = await fetch(asOpened("?/invoke"), {
        method: "POST",
        body,
        headers: { "x-sveltekit-action": "true" },
      });
      const result = deserialize(await response.text());
      if (result.type === "redirect") {
        await applyAction(result);
        return undefined;
      }
      if (result.type === "success" && result.data !== undefined && "outcome" in result.data)
        outcome = result.data.outcome;
      if (result.type === "failure" && result.data?.changed === true) changed = String(result.data.error);
    } catch {
      // A network failure, or the gate's plain-text 413, 429 or 503 that `deserialize` cannot read: unavailable.
    }
    // A run may have sent the member a notice; the bell reads the inbox again rather than waiting out its minute.
    void invalidate("app:bell");
    return { outcome };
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
      version={data.version}
      saved={form !== null && "settingsSaved" in form}
      error={settingsError}
    />
  {/if}
  {#if changed !== undefined}
    <Alert.Root role="alert">
      <Alert.Title>{data.title} has changed</Alert.Title>
      <Alert.Description>
        <p>{changed}</p>
        <Button variant="outline" class="mt-2 min-h-11" onclick={() => location.reload()}>Reload page</Button>
      </Alert.Description>
    </Alert.Root>
  {/if}
  {#key src}
    <PluginFrame title="{data.title} plugin" {src} opened={data.opened} {invoke} />
  {/key}
</section>
