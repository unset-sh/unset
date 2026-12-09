<!--
  The privacy form's fields, shared by Settings › Privacy and Setup › Privacy: who sees the member's page, each
  audience a whole row to tap, and, folded away under a native <details>, whether their follows and friends get a
  public copy. Both opt-ins start off and stay apart from the audience: choosing an audience never changes them.
  `lists` is null when they could not be read (`listsError` says why); the form then saves the audience alone.
  Who is in "Close friends" is picked in Settings › Privacy.
-->
<script lang="ts">
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as NativeRadioGroup from "@unset-sh/ui/components/native-radio-group/index.js";
  type Lists = Readonly<{ publicFollows: boolean; publicFriends: boolean }>;
  let { current, lists, listsError }: { current: string; lists: Lists | null; listsError: string | null } = $props();

  const CHOICES = [
    { value: "public", label: "Public", hint: "Anyone can see your cards." },
    {
      value: "followers",
      label: "Followers",
      hint: "People who follow you, plus friends and close friends. Anyone can follow you without asking.",
    },
    { value: "friends", label: "Friends", hint: "Friends you have accepted, plus close friends." },
    {
      value: "chosen",
      label: "Close friends",
      hint: "Only the people you add to your close friends list.",
    },
    { value: "only-me", label: "Only me", hint: "Nobody else." },
  ] as const;
  const row =
    "flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring";
  const summary = $derived(
    lists === null
      ? ""
      : lists.publicFollows && lists.publicFriends
        ? "Public list sharing: follows and friends"
        : lists.publicFollows
          ? "Public list sharing: follows only"
          : lists.publicFriends
            ? "Public list sharing: friends only"
            : "Public list sharing is off",
  );
</script>

<fieldset class="m-0 grid gap-3 border-0 p-0">
  <legend class="mb-3 text-sm font-medium">Who can see your cards</legend>
  <p class="m-0 text-sm text-muted-foreground">
    Each choice also includes the ones below it in this list. You always see all your cards.
  </p>
  <NativeRadioGroup.Root name="visibility" value={current} required class="grid gap-3">
    {#each CHOICES as choice (choice.value)}
      <label class={row}>
        <NativeRadioGroup.Item
          value={choice.value}
          aria-labelledby="audience-{choice.value}"
          aria-describedby="audience-{choice.value}-hint"
        />
        <span class="grid">
          <span id="audience-{choice.value}" class="font-medium">{choice.label}</span>
          <span id="audience-{choice.value}-hint" class="text-sm text-muted-foreground">{choice.hint}</span>
        </span>
      </label>
    {/each}
  </NativeRadioGroup.Root>
</fieldset>

{#if lists !== null}
  <input type="hidden" name="publicFollowsWas" value={String(lists.publicFollows)} />
  <input type="hidden" name="publicFriendsWas" value={String(lists.publicFriends)} />
  <details class="rounded-lg border">
    <summary class="flex min-h-14 cursor-pointer items-center justify-between gap-3 px-4 py-3">
      <span class="font-medium">{summary}</span>
      <span class="text-sm text-muted-foreground">Change</span>
    </summary>
    <div class="grid gap-3 px-4 pb-4">
      <p class="m-0 text-sm text-muted-foreground">
        Public list sharing lets anyone see who you follow, or who your friends are, including other apps. Turning it
        off removes the public copy, but apps that already read it may keep theirs. It doesn't change who can follow you
        or see your cards.
      </p>
      <label class="flex min-h-12 cursor-pointer items-center gap-3">
        <NativeCheckbox name="publicFollows" checked={lists.publicFollows} />
        Publish my follow list
      </label>
      <label class="flex min-h-12 cursor-pointer items-center gap-3">
        <NativeCheckbox name="publicFriends" checked={lists.publicFriends} />
        Publish my friend list
      </label>
    </div>
  </details>
{:else if listsError !== null}
  <p class="m-0 text-sm text-muted-foreground">{listsError}</p>
{/if}
