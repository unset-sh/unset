<!--
  Saves this page to the member's bookmarks, or takes it off: a plain form posting to the page's `?/bookmark` action
  (#lib/server/bookmarks.ts), so it works with no script. `saved` is the bookmark's key, "" when not saved.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import IconButton from "#lib/components/icon-button.svelte";
  import { holdFocus } from "#lib/components/keep-focus.ts";

  let { subject, saved, name }: { subject: string; saved: string; name: string } = $props();
  let busy = $state(false);
  let said = $state("");

  const sending: SubmitFunction = ({ formElement }) => {
    busy = true;
    said = "";
    const text = saved === "" ? `${name} is in your bookmarks.` : `${name} is out of your bookmarks.`;
    const restore = holdFocus(formElement);
    return async ({ result, update }) => {
      await update({ invalidateAll: false, reset: false });
      await restore();
      busy = false;
      if (result.type === "success") said = text;
    };
  };
</script>

<div role="status" class="sr-only">{said}</div>
<form method="POST" action="?/bookmark" use:enhance={sending} class="contents">
  <input type="hidden" name="subject" value={subject} />
  {#if saved !== ""}<input type="hidden" name="key" value={saved} />{/if}
  <IconButton
    type="submit"
    icon="saved"
    label={saved === "" ? `Bookmark ${name}` : `Bookmarked. Remove ${name} from your bookmarks`}
    variant={saved === "" ? "ghost" : "secondary"}
    aria-busy={busy}
  />
</form>
