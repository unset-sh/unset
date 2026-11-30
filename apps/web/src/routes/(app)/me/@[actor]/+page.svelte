<script lang="ts">
  import { enhance } from "$app/forms";
  import { untrack } from "svelte";
  import { Icon } from "#lib/components/icon/index.js";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import { TextCard } from "#lib/components/ui/text-card/index.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });

  type Draft = { id: string; rkey: string; cid: string; text: string; opened: string };
  let documents = $state<Draft[]>(
    untrack(() =>
      data.documents.length > 0
        ? data.documents.map((document, index) => ({
            ...document,
            opened: document.text,
            id: document.rkey || `draft-${index}`,
          }))
        : [{ id: "draft-0", rkey: "", cid: "", text: "", opened: "" }],
    ),
  );
  type Side = { id: string; cardIds: string[] };
  type Band = { id: string; sides: Side[] };
  type Drop =
    | { kind: "column"; bandId: string; sideId: string; edge: "before" | "after" }
    | { kind: "stack"; bandId: string; sideId: string; cardId: string; edge: "before" | "after" };

  let tooLarge = $state(false);
  let board = $state<HTMLElement | null>(null);
  let maxSides = $state(2);
  let dragging = $state<string | null>(null);
  let drop = $state<Drop | null>(null);
  let bands = $state<Band[]>(
    untrack(() =>
      documents.map((document) => ({
        id: `band-${document.id}`,
        sides: [{ id: `side-${document.id}`, cardIds: [document.id] }],
      })),
    ),
  );
  const changed = $derived(
    documents.filter((document) => document.text.trim() !== "" && document.text !== document.opened),
  );
  const dirty = $derived(documents.some((document) => document.text !== document.opened));
  const notice = $derived(
    form?.save?.stopped === "session_ended"
      ? "That sign-in ended. Sign in again. Your words are still here."
      : tooLarge
        ? "That save is too large to send."
        : form?.error
          ? form.error
          : dirty
            ? "This page has changes to save."
            : "",
  );

  function savedOf(value: unknown): { rkey: string; cid: string; index?: number }[] {
    if (typeof value !== "object" || value === null || !("save" in value)) return [];
    const save = value.save;
    if (typeof save !== "object" || save === null || !("saved" in save) || !Array.isArray(save.saved)) return [];
    return save.saved.flatMap((item: unknown) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as { rkey?: unknown; cid?: unknown; index?: unknown };
      return typeof record.rkey === "string" && typeof record.cid === "string"
        ? [{ rkey: record.rkey, cid: record.cid, ...(typeof record.index === "number" ? { index: record.index } : {}) }]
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

  function discard() {
    for (const draft of documents) draft.text = draft.opened;
    tooLarge = false;
  }

  let nextDraft = untrack(() => documents.length);
  let nextPart = nextDraft;

  $effect(() => {
    const node = board;
    if (node === null) return;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      maxSides = width >= 960 ? 5 : width >= 760 ? 4 : width >= 560 ? 3 : 2;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  });

  function copyBands(list: Band[]): Band[] {
    return list.map((band) => ({
      id: band.id,
      sides: band.sides.map((side) => ({ id: side.id, cardIds: [...side.cardIds] })),
    }));
  }

  function withoutCard(list: Band[], cardId: string): Band[] {
    return list
      .map((band) => ({
        ...band,
        sides: band.sides
          .map((side) => ({ ...side, cardIds: side.cardIds.filter((id) => id !== cardId) }))
          .filter((side) => side.cardIds.length > 0),
      }))
      .filter((band) => band.sides.length > 0);
  }

  function startDrag(event: DragEvent, cardId: string) {
    dragging = cardId;
    event.dataTransfer?.setData("text/plain", cardId);
  }

  function aim(event: DragEvent, band: Band, side: Side, cardIndex: number) {
    if (dragging === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    if (!(event.currentTarget instanceof HTMLElement)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const across = rect.width === 0 ? 0.5 : (event.clientX - rect.left) / rect.width;
    const down = rect.height === 0 ? 0.5 : (event.clientY - rect.top) / rect.height;
    const room = band.sides.length < maxSides;
    const cardId = side.cardIds[cardIndex];
    if (cardId === undefined) return;
    if (across >= 0.72 && room) drop = { kind: "column", bandId: band.id, sideId: side.id, edge: "after" };
    else if (across <= 0.28 && room) drop = { kind: "column", bandId: band.id, sideId: side.id, edge: "before" };
    else if (down >= 0.55) drop = { kind: "stack", bandId: band.id, sideId: side.id, cardId, edge: "after" };
    else drop = { kind: "stack", bandId: band.id, sideId: side.id, cardId, edge: "before" };
  }

  function place(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const cardId = dragging;
    const target = drop;
    dragging = null;
    drop = null;
    if (cardId === null || target === null) return;
    const next = withoutCard(copyBands(bands), cardId);
    if (target.kind === "stack") {
      const band = next.find((item) => item.id === target.bandId);
      const side = band?.sides.find((item) => item.id === target.sideId);
      const at = side?.cardIds.indexOf(target.cardId) ?? -1;
      if (band === undefined || side === undefined || at < 0) return;
      side.cardIds.splice(target.edge === "before" ? at : at + 1, 0, cardId);
      bands = next;
      return;
    }
    const band = next.find((item) => item.id === target.bandId);
    if (band === undefined) return;
    const sideIndex = band.sides.findIndex((item) => item.id === target.sideId);
    if (sideIndex < 0) return;
    if (band.sides.length >= maxSides) {
      const side = band.sides[sideIndex];
      if (side === undefined) return;
      const index = target.edge === "before" ? 0 : side.cardIds.length;
      side.cardIds.splice(index, 0, cardId);
      bands = next;
      return;
    }
    const at = target.edge === "before" ? sideIndex : sideIndex + 1;
    const id = `side-${nextPart}`;
    nextPart += 1;
    band.sides.splice(at, 0, { id, cardIds: [cardId] });
    bands = next;
  }

  function addCard() {
    const id = `draft-${nextDraft}`;
    nextDraft += 1;
    documents = [...documents, { id, rkey: "", cid: "", text: "", opened: "" }];
    bands = [...bands, { id: `band-${id}`, sides: [{ id: `side-${id}`, cardIds: [id] }] }];
  }

  function removeCard(cardId: string) {
    documents = documents.filter((document) => document.id !== cardId);
    bands = withoutCard(copyBands(bands), cardId);
    dragging = null;
    drop = null;
  }
</script>

{#if data.profile === null}
  <p>{data.error}</p>
{:else}
  <form
    method="POST"
    action="?/save"
    class="mx-6 flex flex-col gap-6"
    onsubmit={measure}
    use:enhance={() => {
      return async ({ result, update }) => {
        await update({ reset: false });
        if (result.type !== "success" && result.type !== "failure") return;
        const submitted = documents.filter(
          (document) => document.text.trim() !== "" && document.text !== document.opened,
        );
        for (const item of savedOf(result.data)) {
          const byIndex = item.index === undefined ? undefined : submitted[item.index];
          const draft = byIndex ?? documents.find((document) => document.rkey !== "" && document.rkey === item.rkey);
          if (draft === undefined) continue;
          draft.rkey = item.rkey;
          draft.cid = item.cid;
          draft.opened = draft.text;
        }
      };
    }}
  >
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      {letter}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      previewing={data.asPublic}
      aside={!data.asPublic && notice !== ""}
      views={data.asPublic
        ? [{ href: `/me/@${data.profile.did}`, label: "Editing" }]
        : [{ href: "?view=public", label: "View as public" }]}
    >
      {#if !data.asPublic && notice !== ""}
        <Alert.Root class="save-alert h-full w-full" data-tone="warning">
          <Alert.Title>Unsaved changes</Alert.Title>
          <Alert.Description>
            {#if form?.save?.stopped === "session_ended"}
              That sign-in ended. <a href="/login">Sign in</a> again. Your words are still here.
            {:else}
              {notice}
            {/if}
          </Alert.Description>
          <Alert.Action>
            <Button type="submit" size="xs" disabled={changed.length === 0}>Save</Button>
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
              <MarkdownDocument content={document} copy />
            </Card.Content>
          </Card.Root>
        {:else}
          <p>Nothing on this page is public.</p>
        {/each}
      </div>
    {:else}
      {#each documents as draft (draft.id)}
        {#if draft.text.trim() !== "" && draft.text !== draft.opened}
          <input type="hidden" name="rkey" value={draft.rkey} />
          <input type="hidden" name="cid" value={draft.cid} />
          <input type="hidden" name="text" value={draft.text} />
        {/if}
      {/each}
      <div class="bands" bind:this={board}>
        {#each bands as band (band.id)}
          <div class="band" role="list">
            {#each band.sides as side (side.id)}
              {#if drop?.kind === "column" && drop.bandId === band.id && drop.sideId === side.id && drop.edge === "before"}
                <div
                  class="bg-accent/70 ring-ring min-h-24 min-w-0 flex-1 rounded-xl ring-2"
                  role="presentation"
                  ondragover={(event) => event.preventDefault()}
                  ondrop={place}
                ></div>
              {/if}
              <div class="side">
                {#each side.cardIds as cardId, cardIndex (cardId)}
                  {@const draft = documents.find((document) => document.id === cardId)}
                  {#if drop?.kind === "stack" && drop.bandId === band.id && drop.sideId === side.id && drop.cardId === cardId && drop.edge === "before"}
                    <div
                      class="bg-accent/70 ring-ring h-16 rounded-xl ring-2"
                      role="presentation"
                      ondragover={(event) => event.preventDefault()}
                      ondrop={place}
                    ></div>
                  {/if}
                  {#if draft !== undefined}
                    <div
                      class="flex min-h-24 min-w-0 flex-1 flex-col"
                      role="listitem"
                      class:opacity-50={dragging === cardId}
                      ondragover={(event) => aim(event, band, side, cardIndex)}
                      ondrop={place}
                    >
                      <TextCard
                        bind:value={() => draft.text, (next) => (draft.text = next)}
                        placeholder="Write…"
                        ondragstart={(event) => startDrag(event, cardId)}
                        ondragend={() => {
                          dragging = null;
                          drop = null;
                        }}
                        ondelete={() => removeCard(cardId)}
                      />
                    </div>
                  {/if}
                  {#if drop?.kind === "stack" && drop.bandId === band.id && drop.sideId === side.id && drop.cardId === cardId && drop.edge === "after"}
                    <div
                      class="bg-accent/70 ring-ring h-16 rounded-xl ring-2"
                      role="presentation"
                      ondragover={(event) => event.preventDefault()}
                      ondrop={place}
                    ></div>
                  {/if}
                {/each}
              </div>
              {#if drop?.kind === "column" && drop.bandId === band.id && drop.sideId === side.id && drop.edge === "after"}
                <div
                  class="bg-accent/70 ring-ring min-h-24 min-w-0 flex-1 rounded-xl ring-2"
                  role="presentation"
                  ondragover={(event) => event.preventDefault()}
                  ondrop={place}
                ></div>
              {/if}
            {/each}
          </div>
        {/each}
      </div>
      <button
        type="button"
        class="text-muted-foreground hover:bg-accent/40 flex min-h-28 w-full items-center justify-center gap-2 rounded-xl border border-dashed bg-transparent"
        onclick={addCard}
      >
        <Icon name="add" size={20} />
        <span class="text-sm">Add a card</span>
      </button>
    {/if}
  </form>
{/if}

<style>
  /* Same height as the avatar. The warning tokens still come from the brand recipe. */
  :global([data-slot="alert"].save-alert) {
    padding-block: 0.375rem;
    padding-inline: 0.75rem 6.5rem;
    align-content: center;
  }

  :global([data-slot="alert"].save-alert [data-slot="alert-action"]) {
    top: 0.375rem;
    right: 0.5rem;
    bottom: 0.375rem;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 0.25rem;
  }

  :global([data-slot="alert"].save-alert [data-slot="alert-action"] .cn-button) {
    min-height: 1.5rem;
    height: 1.5rem;
    padding-inline: 0.5rem;
  }

  /* A card is full width until another is dropped beside it. A row holds up to five on a wide page. */
  .bands {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .band {
    display: flex;
    align-items: stretch;
    gap: 1.5rem;
  }

  .side {
    display: flex;
    min-width: 0;
    flex: 1 1 0;
    flex-direction: column;
    gap: 1.5rem;
  }
</style>
