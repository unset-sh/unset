<!--
  The privacy form's fields, shared by Settings › Privacy and Setup › Privacy: who sees the member's page, each
  audience a whole row to tap, and, folded away under a native <details>, whether their follows and friends get a
  public copy. Both opt-ins start off and stay apart from the audience: choosing an audience never changes them.
  `lists` is null when they could not be read (`listsError` says why); the form then saves the audience alone.
  shortcut: People I choose has no picker yet (no API keeps the list), so it shows only to the member until one does.
-->
<script lang="ts">
  type Lists = Readonly<{ publicFollows: boolean; publicFriends: boolean }>;
  let {
    current,
    lists,
    listsError,
    onlyMe = true,
  }: { current: string; lists: Lists | null; listsError: string | null; onlyMe?: boolean } = $props();

  const CHOICES = [
    { value: "public", label: "Public", hint: "Anyone can see your page." },
    { value: "followers", label: "Followers", hint: "People who follow you." },
    { value: "friends", label: "Friends", hint: "People you are friends with." },
    {
      value: "chosen",
      label: "People I choose",
      hint: "Only you for now. Picking people from anywhere on the network comes soon.",
    },
    { value: "only-me", label: "Only me", hint: "Nobody else." },
  ] as const;
  const shown = $derived(onlyMe ? CHOICES : CHOICES.filter((choice) => choice.value !== "only-me"));
  const row =
    "flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring";
  const summary = $derived(
    lists === null
      ? ""
      : lists.publicFollows && lists.publicFriends
        ? "Follows and friends are public"
        : lists.publicFollows
          ? "Follows are public, friends are private"
          : lists.publicFriends
            ? "Friends are public, follows are private"
            : "Follows and friends are private",
  );
</script>

<fieldset class="m-0 grid gap-3 border-0 p-0">
  <legend class="mb-3 text-sm font-medium">Who can see your page</legend>
  {#each shown as choice (choice.value)}
    <label class={row}>
      <input
        type="radio"
        name="visibility"
        value={choice.value}
        checked={current === choice.value}
        required
        class="size-5 shrink-0 accent-foreground"
      />
      <span class="grid">
        <span class="font-medium">{choice.label}</span>
        <span class="text-sm text-muted-foreground">{choice.hint}</span>
      </span>
    </label>
  {/each}
</fieldset>

{#if lists !== null}
  <input type="hidden" name="lists" value="" />
  <details class="rounded-lg border">
    <summary class="flex min-h-14 cursor-pointer items-center justify-between gap-3 px-4 py-3">
      <span class="font-medium">{summary}</span>
      <span class="text-sm text-muted-foreground">Change</span>
    </summary>
    <div class="grid gap-3 px-4 pb-4">
      <p class="m-0 text-sm text-muted-foreground">
        Each one publishes a public copy of that list. Your page's audience doesn't change them.
      </p>
      <label class="flex min-h-12 cursor-pointer items-center gap-3">
        <input type="checkbox" name="publicFollows" checked={lists.publicFollows} class="size-5 accent-foreground" />
        Show who I follow publicly
      </label>
      <label class="flex min-h-12 cursor-pointer items-center gap-3">
        <input type="checkbox" name="publicFriends" checked={lists.publicFriends} class="size-5 accent-foreground" />
        Show my friends publicly
      </label>
    </div>
  </details>
{:else if listsError !== null}
  <p class="m-0 text-sm text-muted-foreground">{listsError}</p>
{/if}
