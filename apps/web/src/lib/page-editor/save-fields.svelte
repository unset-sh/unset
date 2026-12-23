<!-- The hidden fields the save action reads: one set per card that changed. -->
<script lang="ts">
  import { layoutField, placesField } from "#lib/card-board/layout.ts";
  import { opOf } from "#lib/page-editor/save-form.ts";
  import type { toSend } from "#lib/page-editor/drafts.ts";

  let {
    changed,
    audienceOf,
    firstPage = false,
  }: {
    changed: ReturnType<typeof toSend>;
    /** Whom the editor shows as reading a card, by draft id; absent where cards have no audience of their own. */
    audienceOf?: ((id: string) => string) | undefined;
    /** The member has no page yet, so this save makes their first. */
    firstPage?: boolean;
  } = $props();
</script>

{#if firstPage}<input type="hidden" name="firstPage" value="1" />{/if}
{#each changed as entry (entry.id)}
  <input type="hidden" name="op" value={opOf(entry)} />
  <input type="hidden" name="rkey" value={entry.rkey} />
  <input type="hidden" name="cid" value={entry.cid} />
  <input type="hidden" name="key" value={"key" in entry ? entry.key : ""} />
  <input
    type="hidden"
    name="audience"
    value={"text" in entry || "content" in entry ? (audienceOf?.(entry.id) ?? "") : ""}
  />
  <input type="hidden" name="text" value={"text" in entry ? entry.text : ""} />
  <input
    type="hidden"
    name="pictures"
    value={"pictures" in entry && entry.pictures ? JSON.stringify(entry.pictures) : ""}
  />
  <input type="hidden" name="layout" value={"layout" in entry && entry.layout ? layoutField(entry.layout) : ""} />
  <input type="hidden" name="from" value={"from" in entry && entry.from ? placesField(entry.from) : ""} />
  <input type="hidden" name="surface" value={"surface" in entry ? (entry.surface ?? "") : ""} />
  <input type="hidden" name="content" value={"content" in entry ? JSON.stringify(entry.content) : ""} />
{/each}
