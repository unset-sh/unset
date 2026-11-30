<script lang="ts">
  import { untrack } from "svelte";
  import { enhance } from "$app/forms";
  import { beforeNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Icon } from "#lib/components/icon/index.js";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import { TextCard } from "#lib/components/ui/text-card/index.ts";
  import type { PageProps, SubmitFunction } from "./$types";
  import {
    type Draft,
    type SavedCard,
    draftsAfterReload,
    draftsAfterSave,
    openedDraft,
    saveBytes,
    sentText,
  } from "./drafts.ts";
  import { MAX_SAVE_BYTES } from "./limits.ts";

  let { data, form }: PageProps = $props();

  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });

  /** Plain counter for the ids of cards not saved yet; never read by the template. */
  let nextDraft = 0;
  const blank = (): Draft => ({ id: `draft-${nextDraft++}`, rkey: "", cid: "", opened: "", text: "" });
  const opened = (cards: readonly SavedCard[]): Draft[] => (cards.length > 0 ? cards.map(openedDraft) : [blank()]);

  /** The cards as the member edits them. They outlive a reload of the page's data, which never drops typed words. */
  let documents = $state<Draft[]>(untrack(() => opened(data.documents)));
  /** The words each card in the save that is out carried, by draft id; null when no save is out. */
  let saving = $state.raw<ReadonlyMap<string, string> | null>(null);
  let tooLarge = $state(false);
  /** The card just added, which takes the caret once its editor exists. */
  let focusOn = $state<string | null>(null);

  // A reload that is not a save's (a theme change runs invalidateAll, and so does the way back from the public view)
  // merges in the reloaded cards for drafts with no edits. A save's own reload is reconciled once update() returns,
  // below, against the drafts as they are then.
  $effect.pre(() => {
    const cards = data.documents;
    if (data.asPublic) return;
    untrack(() => {
      if (saving === null) documents = draftsAfterReload(cards, $state.snapshot(documents));
    });
  });

  const changed = $derived(
    documents.filter((document) => document.text.trim() !== "" && document.text !== document.opened),
  );
  const dirty = $derived(documents.some((document) => document.text !== document.opened));
  // Why the last save was not saved, from the action's answer. Both are written here too: Discard clears them, and an
  // answer that never reached the action sets them, until the next answer does.
  let sessionEnded = $derived(form?.save?.stopped === "session_ended");
  let failure = $derived(sessionEnded ? "" : (form?.error ?? ""));
  const showNotice = $derived(!data.asPublic && (tooLarge || sessionEnded || failure !== "" || dirty));

  // Leaving the page loses unsaved words, so it asks first. The public preview is the same page, and its drafts stay.
  // The view toggle names the page by DID while the address may hold the handle, so the route id is what matches.
  beforeNavigate(({ to, cancel, willUnload }) => {
    const samePage = to?.route.id === page.route.id;
    // While a save is out the preview waits: its reload holds no cards, so the save's answer could not give the new
    // cards their rkeys and the next save would create them again.
    if (samePage && saving !== null) {
      cancel();
      return;
    }
    if (!dirty || samePage) return;
    // On an unload the browser asks itself (SvelteKit 3.2.0 beforeNavigate, `willUnload`).
    if (willUnload || !confirm("Leave this page? Your unsaved changes will be lost.")) cancel();
  });

  function discard() {
    for (const draft of documents) draft.text = draft.opened;
    tooLarge = false;
    failure = "";
    sessionEnded = false;
  }

  const save: SubmitFunction = ({ formData, cancel }) => {
    // One save at a time: a second one would send the same new cards again before the first gives them rkeys.
    if (saving !== null) {
      cancel();
      return;
    }
    // The gate refuses a body over the route's limit with a plain-text 413, which enhance cannot read, so a save
    // that large is stopped here and the words stay.
    tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (tooLarge) {
      cancel();
      return;
    }
    // What this save sends, as the action will read it. The drafts can change while it is out.
    const sent = new Map(changed.map((draft) => [draft.id, sentText(draft.text)]));
    saving = sent;
    return async ({ result, update }) => {
      try {
        // An error (the gate's plain-text 429 or 503, a crash, no network) would swap in the error page and lose
        // every draft, so it stays here (SvelteKit 3.2.0 src/runtime/app/forms/client.js, fallback_callback).
        if (result.type === "error") {
          sessionEnded = false;
          failure = "That didn't go through. Try again in a moment. Your words are still here.";
          return;
        }
        await update({ reset: false });
        if (result.type === "success") {
          documents = draftsAfterSave(data.documents, $state.snapshot(documents), sent);
        }
      } finally {
        saving = null;
      }
    };
  };

  function addCard() {
    const draft = blank();
    documents.push(draft);
    focusOn = draft.id;
  }
</script>

{#if data.profile === null}
  <p>{data.error}</p>
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else}
  <form method="POST" action="?/save" class="mx-6 flex flex-col gap-6" use:enhance={save}>
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      {letter}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      previewing={data.asPublic}
      aside={showNotice}
      ownPage={data.profile.did}
    >
      {#if tooLarge || sessionEnded || failure !== ""}
        <Alert.Root data-tone="danger">
          <Alert.Title>Not saved</Alert.Title>
          <Alert.Description>
            {#if tooLarge}
              That is too large to save at once. Shorten a card, then save again. Your words are still here.
            {:else if sessionEnded}
              That sign-in ended. <a href={resolve("/login")}>Sign in</a> again. Your words are still here.
            {:else}
              {failure}
            {/if}
          </Alert.Description>
          <Alert.Action>
            <Button type="submit" size="xs" disabled={changed.length === 0 || saving !== null}>Save</Button>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {:else if changed.length > 0}
        <Alert.Root role="status" data-tone="warning">
          <Alert.Title>Unsaved changes</Alert.Title>
          <Alert.Description>This page has changes to save.</Alert.Description>
          <Alert.Action>
            <Button type="submit" size="xs" disabled={saving !== null}>Save</Button>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {:else if dirty}
        <Alert.Root role="status" data-tone="info">
          <Alert.Title>Nothing to save</Alert.Title>
          <Alert.Description>An empty card isn't saved, and emptying a card doesn't remove it.</Alert.Description>
          <Alert.Action>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {/if}
    </ProfileHeader>
    {#if data.asPublic}
      <div class="flex flex-col gap-6">
        {#each data.publicDocuments as document, index (index)}
          <Card.Root>
            <Card.Content>
              <MarkdownDocument content={document} />
            </Card.Content>
          </Card.Root>
        {:else}
          <p>Nothing on this page is public.</p>
        {/each}
      </div>
    {:else}
      {#each changed as draft (draft.id)}
        <input type="hidden" name="rkey" value={draft.rkey} />
        <input type="hidden" name="cid" value={draft.cid} />
        <input type="hidden" name="text" value={draft.text} />
      {/each}
      {#each documents as draft, index (draft.id)}
        <TextCard
          bind:value={draft.text}
          label="Card {index + 1}"
          placeholder="Write…"
          autofocus={draft.id === focusOn}
        />
      {/each}
      <Button type="button" variant="outline" class="w-full" onclick={addCard}>
        <Icon name="add" size={16} />
        Add a card
      </Button>
    {/if}
  </form>
{/if}
