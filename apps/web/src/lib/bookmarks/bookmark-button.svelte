<!--
  Saves this page or card to the member's bookmarks, or takes it off, as a plain form posting to the page's
  `?/bookmark` action (#lib/server/bookmarks.ts). A save sent again, with or without script, carries the same key.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import { page } from "$app/state";
  import type { BookmarkState } from "./subject.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import { holdFocus } from "#lib/components/keep-focus.ts";

  let {
    subject,
    bookmark,
    name,
    class: className,
  }: { subject: string; bookmark: BookmarkState; name: string; class?: string } = $props();
  let saved = $derived(bookmark.saved);
  // What the last form answered, when it was this button's: after a refusal the next save is the same one.
  const answered = $derived(page.form as { subject?: string; key?: string } | null | undefined);
  const key = $derived(answered?.subject === subject ? (answered.key ?? bookmark.key) : bookmark.key);
  let busy = $state(false);
  let said = $state("");

  const sending: SubmitFunction = ({ formElement }) => {
    busy = true;
    said = "";
    const text = saved ? `${name} is out of your bookmarks.` : `${name} is in your bookmarks.`;
    const restore = holdFocus(formElement);
    return async ({ result, update }) => {
      await update({ refreshAll: false, reset: false });
      await restore();
      busy = false;
      if (result.type === "success") {
        said = text;
        const answer: unknown = result.data?.["bookmarked"];
        if (typeof answer === "boolean") saved = answer;
      }
    };
  };
</script>

<div role="status" class="sr-only">{said}</div>
<form
  method="POST"
  autocomplete="off"
  action={asOpened("?/bookmark")}
  use:enhance={sending}
  class={className ?? "contents"}
>
  <input type="hidden" name="subject" value={subject} />
  <input type="hidden" name="key" value={key} />
  {#if saved}<input type="hidden" name="remove" value="1" />{/if}
  <IconButton
    type="submit"
    icon={saved ? "saved-filled" : "saved"}
    label={saved ? `Bookmarked. Remove ${name} from your bookmarks` : `Bookmark ${name}`}
    variant="ghost"
    aria-busy={busy}
  />
</form>
