<script lang="ts">
  import { enhance } from "$app/forms";
  import { untrack } from "svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { TextCard } from "#lib/components/ui/text-card/index.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });

  type Draft = { rkey: string; cid: string; text: string; opened: string };
  let documents = $state<Draft[]>(
    untrack(() =>
      data.documents.length > 0
        ? data.documents.map((document) => ({ ...document, opened: document.text }))
        : [{ rkey: "", cid: "", text: "", opened: "" }],
    ),
  );
  let tooLarge = $state(false);
  const changed = $derived(documents.filter((document) => document.rkey !== "" && document.text !== document.opened));

  function savedOf(value: unknown): { rkey: string; cid: string }[] {
    if (typeof value !== "object" || value === null || !("save" in value)) return [];
    const save = value.save;
    if (typeof save !== "object" || save === null || !("saved" in save) || !Array.isArray(save.saved)) return [];
    return save.saved.flatMap((item: unknown) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as { rkey?: unknown; cid?: unknown };
      return typeof record.rkey === "string" && typeof record.cid === "string"
        ? [{ rkey: record.rkey, cid: record.cid }]
        : [];
    });
  }

  function measure(event: SubmitEvent) {
    const body = new URLSearchParams();
    for (const document of changed) {
      body.append("rkey", document.rkey);
      body.append("cid", document.cid);
      body.append("text", document.text);
    }
    tooLarge = new TextEncoder().encode(body.toString()).length > 24_576;
    if (tooLarge) event.preventDefault();
  }
</script>

{#if data.profile === null}
  <p>{data.error}</p>
{:else}
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-6">
    <header class="flex flex-col gap-4">
      <div class="flex items-center gap-4">
        <span
          aria-hidden="true"
          class="bg-muted text-muted-foreground flex size-16 items-center justify-center rounded-xl text-xl font-medium"
          >{letter}</span
        >
        <div class="flex min-w-0 flex-col gap-1">
          <h1 class="text-2xl font-medium break-all">{data.name}</h1>
          {#if typeof data.profile.handle === "string" && data.profile.handle !== ""}
            <p class="text-muted-foreground text-sm break-all">{data.profile.handle}</p>
          {/if}
        </div>
      </div>
      {#if data.profile.description}
        <p class="max-w-prose text-sm leading-relaxed whitespace-pre-line break-words">{data.profile.description}</p>
      {/if}
      <dl>
        <dt class="text-muted-foreground text-sm">DID</dt>
        <dd><code class="break-all">{data.profile.did}</code></dd>
      </dl>
    </header>
    {#if data.error}<p>{data.error}</p>{/if}
    {#if form?.error}<p>{form.error}</p>{/if}
    {#if tooLarge}<p>That save is too large to send.</p>{/if}
    {#if form?.save?.stopped === "session_ended"}
      <p>That sign-in ended. <a href="/login">Sign in</a> again. Your words are still on this page.</p>
    {/if}
    <form
      method="POST"
      action="?/save"
      class="flex flex-col gap-6"
      onsubmit={measure}
      use:enhance={() => {
        return async ({ result, update }) => {
          await update({ reset: false });
          if (result.type !== "success" && result.type !== "failure") return;
          for (const item of savedOf(result.data)) {
            const draft = documents.find((document) => document.rkey === item.rkey);
            if (draft === undefined) continue;
            draft.cid = item.cid;
            draft.opened = draft.text;
          }
        };
      }}
    >
      {#each documents as _, index (documents[index]?.rkey || index)}
        {@const draft = documents[index]}
        {#if draft !== undefined && draft.rkey !== "" && draft.text !== draft.opened}
          <input type="hidden" name="rkey" value={draft.rkey} />
          <input type="hidden" name="cid" value={draft.cid} />
          <input type="hidden" name="text" value={draft.text} />
        {/if}
        {#if draft !== undefined}
          <TextCard bind:value={() => draft.text, (next) => (draft.text = next)} title="Text" placeholder="Write…" />
        {/if}
      {/each}
      <Button type="submit">Save</Button>
    </form>
  </div>
{/if}
