<script lang="ts">
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { untrack } from "svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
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
    // A plain value measured once per submit, never read reactively.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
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
    {#if changed.length > 0 || form?.error || tooLarge || form?.save?.stopped === "session_ended"}
      <div class="bg-background sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b py-3">
        {#if changed.length > 0}<span class="text-sm">{changed.length} unsaved</span>{/if}
        {#if form?.error}<p class="text-sm">{form.error}</p>{/if}
        {#if tooLarge}<p class="text-sm">That save is too large to send.</p>{/if}
        {#if form?.save?.stopped === "session_ended"}
          <p class="text-sm">
            That sign-in ended. <a href={resolve("/login")}>Sign in</a> again. Your words are still here.
          </p>
        {/if}
        <Button type="submit" class="ms-auto" disabled={changed.length === 0}>Save</Button>
      </div>
    {/if}
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      {letter}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      editHref="/settings/profile"
      publicHref={`/@${data.profile.did}`}
    />
    {#each documents as _, index (documents[index]?.rkey || index)}
      {@const draft = documents[index]}
      {#if draft !== undefined && draft.rkey !== "" && draft.text !== draft.opened}
        <input type="hidden" name="rkey" value={draft.rkey} />
        <input type="hidden" name="cid" value={draft.cid} />
        <input type="hidden" name="text" value={draft.text} />
      {/if}
      {#if draft !== undefined}
        <TextCard bind:value={() => draft.text, (next) => (draft.text = next)} placeholder="Write…" />
      {/if}
    {/each}
  </form>
{/if}
