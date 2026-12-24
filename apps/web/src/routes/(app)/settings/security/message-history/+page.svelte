<script lang="ts">
  // Settings › Security › Message history: deleting the old messages kept for old recovery keys. A plain form; on
  // `stepUp` the page runs the passkey step before sending it once more, asking again with a button if it was not used.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();
  let confirmDialog = $state<ReturnType<typeof ConfirmDialog>>();

  /** Set by the passkey step when it did not finish; the server's own refusal otherwise. */
  let prompt = $state<string | null>(null);
  const error = $derived(prompt ?? form?.error ?? null);
  let deleteForm = $state<HTMLFormElement>();
  let sending = $state(false);
  // A second `stepUp` in a row is shown as the refusal it is, never another prompt.
  let stepping = false;
  const deleting: SubmitFunction = () => {
    prompt = null;
    sending = true;
    return async ({ result, update }) => {
      if (result.type !== "failure" || result.data?.["stepUp"] !== true || stepping) {
        stepping = false;
        sending = false;
        return update();
      }
      stepping = true;
      const problem = (await confirmDialog?.ask("passkey")) ?? null;
      if (problem !== null) {
        prompt = problem;
        stepping = false;
        sending = false;
        return;
      }
      deleteForm?.requestSubmit();
    };
  };
</script>

<svelte:head><title>Delete message history · unset</title></svelte:head>

<ConfirmDialog bind:this={confirmDialog} methods={null} />
<Card.Root class="w-full" role="region" aria-labelledby="history-title">
  <Card.Header>
    <Card.Title><h1 id="history-title">Delete your message history?</h1></Card.Title>
    <Card.Description>
      When your Messages key is reset or you get a new recovery key, your old messages are kept, locked, so your old
      recovery key, or a passkey you had then, can still open them.
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if form?.deleted}
      <p role="status" class="m-0">
        The copies kept for old recovery keys and every photo and file you sent were deleted. Text your current key
        opens is still here.
      </p>
    {:else}
      <ul class="m-0 list-disc ps-5 text-sm text-muted-foreground">
        <li>This permanently deletes the old messages kept for your old recovery keys.</li>
        <li>After this, no old recovery key or older passkey can open them, for you or anyone.</li>
        <li>Every photo and file you sent is deleted too, in every conversation.</li>
        <li>Text messages your current recovery key opens stay.</li>
      </ul>
      <p class="m-0 text-sm text-muted-foreground">This cannot be undone. You'll confirm with your passkey.</p>
      {#if error !== null}
        <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
      {/if}
    {/if}
  </Card.Content>
  <Card.Footer class="flex flex-wrap gap-2">
    {#if form?.deleted}
      <Button variant="outline" href="/settings/security">Back to Security</Button>
    {:else}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("?/delete")}
        bind:this={deleteForm}
        use:enhance={deleting}
      >
        <Button type="submit" variant="destructive" disabled={sending}
          ><Icon name="delete" size={16} />Delete message history</Button
        >
      </form>
      <Button variant="ghost" href="/settings/security">Cancel</Button>
    {/if}
  </Card.Footer>
</Card.Root>
