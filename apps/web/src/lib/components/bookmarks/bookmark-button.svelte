<!--
  Saves this page to the member's bookmarks, or takes it off: a plain form posting to the page's `?/bookmark` action
  (#lib/server/bookmarks.ts), so it works with no script. `saved` is the bookmark's key, "" when not saved; with
  script, the button keeps the answer to its own last press, so several on one page each stay right.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import IconButton from "#lib/components/icon-button.svelte";
  import { holdFocus } from "#lib/components/keep-focus.ts";

  let {
    subject,
    saved,
    name,
    class: className,
  }: { subject: string; saved: string; name: string; class?: string } = $props();
  let current = $derived(saved);
  let busy = $state(false);
  let said = $state("");

  const sending: SubmitFunction = ({ formElement }) => {
    busy = true;
    said = "";
    const text = current === "" ? `${name} is in your bookmarks.` : `${name} is out of your bookmarks.`;
    const restore = holdFocus(formElement);
    return async ({ result, update }) => {
      await update({ invalidateAll: false, reset: false });
      await restore();
      busy = false;
      if (result.type === "success") {
        said = text;
        const answer = result.data?.["bookmarked"];
        if (typeof answer === "string") current = answer;
      }
    };
  };
</script>

<div role="status" class="sr-only">{said}</div>
<form method="POST" action="?/bookmark" use:enhance={sending} class={className ?? "contents"}>
  <input type="hidden" name="subject" value={subject} />
  {#if current !== ""}<input type="hidden" name="key" value={current} />{/if}
  <IconButton
    type="submit"
    icon="saved"
    label={current === "" ? `Bookmark ${name}` : `Bookmarked. Remove ${name} from your bookmarks`}
    variant={current === "" ? "ghost" : "secondary"}
    aria-busy={busy}
  />
</form>
