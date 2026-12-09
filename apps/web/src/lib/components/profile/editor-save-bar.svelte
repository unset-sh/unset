<script lang="ts">
  import type { Snippet } from "svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Kbd } from "@unset-sh/ui/components/ui/kbd/index.js";

  let {
    status,
    barHeight = $bindable(),
    saveKeys,
    loginLink,
    publicLink,
    undo,
    discard,
    confirmDiscard,
  }: {
    status: Readonly<{
      tooLarge: boolean;
      sessionEnded: boolean;
      signInAgain: boolean;
      saveIncomplete: boolean;
      canUndo: boolean;
      unsaved: boolean;
      dirty: boolean;
      saved: boolean;
      saveDisabled: boolean;
      failure: string;
      undoTitle: string | null;
      unwritten: readonly string[];
    }>;
    barHeight: number;
    saveKeys: string;
    loginLink: Snippet;
    publicLink: Snippet;
    undo: () => void | Promise<void>;
    discard: () => void;
    confirmDiscard: () => void;
  } = $props();
</script>

<!-- Room at the page's end, so the last row of cards and their handles scroll clear of the bar. -->
<div aria-hidden="true" class="h-(--save-bar-space)"></div>
<!-- A bar that floats at the bottom of the window, so it is in view wherever the member is on the page. It
     slides in (tw-animate-css 1.4.0 animate-in and slide-in-from-bottom), and appears at once when motion is
     unwelcome (Tailwind's motion-reduce variant, prefers-reduced-motion: reduce). -->
<div
  id="save-bar"
  class="fixed inset-x-0 bottom-5 z-10 mx-auto w-[min(36rem,calc(100vw-1.5rem))] animate-in duration-250 slide-in-from-bottom motion-reduce:animate-none"
  bind:offsetHeight={barHeight}
>
  {#if status.tooLarge || status.sessionEnded || status.signInAgain || status.saveIncomplete || status.failure !== ""}
    <Alert.Root id="save-notice" tabindex={-1} data-tone="danger" data-elevated>
      <Alert.Title>{status.saveIncomplete ? "Save incomplete" : "Not saved"}</Alert.Title>
      <Alert.Description>
        {#if status.tooLarge}
          That is too large to save at once. Shorten a card, then save again. Your words are still here.
        {:else if status.sessionEnded}
          That sign-in ended. {@render loginLink()} again. Your words are still here.
        {:else if status.signInAgain}
          Your sign-in is from before pictures could be added. {@render loginLink()} again, then save.
        {:else if status.saveIncomplete}
          Some changes may already be saved. Retry to finish saving and update who can see your cards. Your unsaved
          changes are still here.
        {:else}
          {status.failure}
        {/if}
      </Alert.Description>
      <Alert.Action>
        <!-- A card deleted after the failure can still come back. -->
        {#if status.canUndo}
          <IconButton
            type="button"
            variant="outline"
            size="icon-xs"
            icon="tabler:arrow-back-up"
            label="Undo"
            onclick={undo}
          />
        {/if}
        <IconButton
          type="button"
          variant="outline"
          size="icon-xs"
          icon="delete"
          label="Discard changes"
          onclick={confirmDiscard}
        />
        {@render saveButton(status.saveDisabled)}
      </Alert.Action>
    </Alert.Root>
  {:else if status.unsaved || status.canUndo}
    <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="warning" data-elevated>
      <Alert.Title>{status.canUndo && status.undoTitle !== null ? status.undoTitle : "Unsaved changes"}</Alert.Title>
      <Alert.Description>
        {#if status.unwritten.length > 0}
          <ul>
            {#each status.unwritten as line (line)}<li>{line}</li>{/each}
          </ul>
          Your changes are still here.
        {:else if status.unsaved}
          Your page has changes to save.
        {:else}
          Nothing to save.
        {/if}
      </Alert.Description>
      <Alert.Action>
        {#if status.canUndo}
          <IconButton
            type="button"
            variant="outline"
            size="icon-xs"
            icon="tabler:arrow-back-up"
            label="Undo"
            onclick={undo}
          />
        {/if}
        {#if status.unsaved}
          <IconButton
            type="button"
            variant="outline"
            size="icon-xs"
            icon="delete"
            label="Discard changes"
            onclick={confirmDiscard}
          />
          {@render saveButton(status.saveDisabled)}
        {/if}
      </Alert.Action>
    </Alert.Root>
  {:else if status.dirty}
    <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="info" data-elevated>
      <Alert.Title>Nothing to save</Alert.Title>
      <Alert.Description>An empty card isn't saved, and emptying a card doesn't remove it.</Alert.Description>
      <Alert.Action>
        <IconButton
          type="button"
          variant="outline"
          size="icon-xs"
          icon="delete"
          label="Discard changes"
          onclick={discard}
        />
      </Alert.Action>
    </Alert.Root>
  {:else if status.saved}
    <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="success" data-elevated>
      <Alert.Title>Saved</Alert.Title>
      <Alert.Description>Your page is live at {@render publicLink()}.</Alert.Description>
    </Alert.Root>
  {/if}
</div>

{#snippet saveButton(disabled: boolean)}
  <Button type="submit" size="xs" {disabled} aria-keyshortcuts="Control+S Meta+S"
    >{status.saveIncomplete ? "Retry" : "Save"}
    <Kbd aria-hidden="true" class="pointer-coarse:hidden">{saveKeys}</Kbd></Button
  >
{/snippet}
