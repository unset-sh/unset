<!-- The hidden fields the save action reads: one set per card that changed, so the form saves without JavaScript. -->
<script lang="ts">
  import { layoutField } from "#lib/card-board/layout.ts";
  import { opOf } from "#lib/page-editor/save-form.ts";
  import type { toSend } from "#lib/page-editor/drafts.ts";

  let { changed }: { changed: ReturnType<typeof toSend> } = $props();
</script>

{#each changed as entry (entry.id)}
  <input type="hidden" name="op" value={opOf(entry)} />
  <input type="hidden" name="rkey" value={entry.rkey} />
  <input type="hidden" name="cid" value={entry.cid} />
  <input type="hidden" name="key" value={"key" in entry ? entry.key : ""} />
  <input type="hidden" name="text" value={"text" in entry ? entry.text : ""} />
  <input type="hidden" name="layout" value={"layout" in entry && entry.layout ? layoutField(entry.layout) : ""} />
  <input type="hidden" name="surface" value={"surface" in entry ? (entry.surface ?? "") : ""} />
  <input type="hidden" name="content" value={"content" in entry ? JSON.stringify(entry.content) : ""} />
{/each}
