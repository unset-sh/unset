<!--
  A visitor's follow and friendship with the member whose page this is, as icon buttons. Follow is made at once and
  Following undoes it; Add friend sends a request, the clock withdraws it, and Friends ends it after a confirmation.
  Plain forms posting to the page, so they work with or without script.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import { invalidate } from "$app/navigation";
  import { page } from "$app/state";
  import ConfirmAction from "../components/confirm/confirm-action.svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import { holdFocus } from "#lib/components/keep-focus.ts";
  import type { SubmitFunction } from "$app/forms";

  type Relation = "none" | "pending" | "accepted";
  type Props = {
    did: string;
    name: string;
    follow: Relation;
    friend: Relation;
    /**
     * The friendship, or the request that waits: only that one is ended from here, however old the page is. Undefined
     * where the page could not read which, as right after asking: it says so then, and whichever there is ends.
     */
    friendship?: string | undefined;
  };
  let { did, name, follow, friend, friendship }: Props = $props();
  let ending = $state<ReturnType<typeof ConfirmAction>>();

  // The page redraws a moment after a press, with nothing to hear: the button says it is busy meanwhile, and a status
  // line that is always on the page says what was done.
  let busy = $state<"follow" | "friend" | null>(null);
  let said = $state("");
  const sending =
    (form: "follow" | "friend", done: () => string): SubmitFunction =>
    ({ formElement }) => {
      busy = form;
      said = "";
      const text = done();
      const restore = holdFocus(formElement);
      return async ({ result, update }) => {
        // Only the page's own load reruns (it declares app:relations), not the shell's bell, counts and setup.
        await update({ refreshAll: false });
        // Refused, what the page shows may be old, as after `friendship_changed`.
        if (result.type === "success" || result.type === "failure") await invalidate("app:relations");
        await restore();
        busy = null;
        if (result.type === "success") said = text;
      };
    };
  // Read when the form is sent, before the page changes the state they describe.
  const followDone = () => (follow === "none" ? `Now following ${name}.` : `Unfollowed ${name}.`);
  const friendDone = () =>
    friend === "none" ? `Friend request sent to ${name}.` : `Friend request to ${name} withdrawn.`;
</script>

{#snippet shown()}
  <input type="hidden" name="friendship" value={friendship ?? "unread"} />
{/snippet}

<div role="status" class="sr-only">{said}</div>

<form
  method="POST"
  autocomplete="off"
  action={asOpened("?/follow")}
  use:enhance={sending("follow", followDone)}
  class="contents"
>
  <input type="hidden" name="did" value={did} />
  {#if follow === "none"}
    <input type="hidden" name="ask" value="1" />
    <IconButton
      type="submit"
      icon="tabler:user-star"
      label="Follow {name}"
      variant="ghost"
      aria-busy={busy === "follow"}
    />
  {:else}
    <!-- A follow still pending from an earlier version reads the same: unfollowing withdraws it. -->
    <IconButton
      type="submit"
      icon="tabler:user-check"
      label="Following {name}. Unfollow"
      variant="secondary"
      aria-busy={busy === "follow"}
    />
  {/if}
</form>
<!-- One box for the friendship, so ending it leaves focus on the Add friend button that takes its place. -->
<div class="contents">
  <form
    method="POST"
    autocomplete="off"
    action={asOpened("?/friend")}
    use:enhance={sending("friend", friendDone)}
    class="contents"
  >
    <input type="hidden" name="did" value={did} />
    {#if friend === "none"}
      <input type="hidden" name="ask" value="1" />
      <IconButton
        type="submit"
        icon="tabler:users-plus"
        label="Add {name} as a friend"
        variant="ghost"
        aria-busy={busy === "friend"}
      />
    {:else if friend === "pending"}
      {@render shown()}
      <IconButton
        type="submit"
        icon="tabler:clock"
        label="Friend request sent. Cancel it"
        variant="ghost"
        aria-busy={busy === "friend"}
      />
    {/if}
  </form>
  {#if friend === "accepted"}
    <!-- A button in a GET form, so it asks the same question with no script as the link to ?confirm=unfriend does. -->
    <form method="GET" action={page.url.pathname} class="contents">
      {#each [...page.url.searchParams].filter(([key]) => key !== "confirm") as [key, value], at (at)}
        <input type="hidden" name={key} {value} />
      {/each}
      <input type="hidden" name="confirm" value="unfriend" />
      <IconButton
        type="submit"
        icon="tabler:users-check"
        label="Friends with {name}. End the friendship"
        variant="secondary"
        onclick={(event: MouseEvent) => {
          event.preventDefault();
          ending?.openFrom(event.currentTarget as HTMLElement);
        }}
      />
    </form>
    <ConfirmAction
      bind:this={ending}
      key="unfriend"
      action={asOpened("?/friend")}
      title="End your friendship with {name}?"
      description="You stop seeing what each of you shares with friends. Following stays as it is. They get a notification, and either of you can ask again later."
      confirmLabel="End friendship"
    >
      {#snippet fields()}<input type="hidden" name="did" value={did} />{@render shown()}{/snippet}
    </ConfirmAction>
  {/if}
</div>
