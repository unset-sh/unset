<!--
  Settings › Account's deletion request: for a member who has a way to confirm and can no longer use it. Before asking,
  it says when deletion would become possible and when the request would lapse; once asked, it shows those times and a
  cancel button, on every browser the member is signed in on. A deletion that has begun and stopped before the account
  is the member's to finish, and it says how.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { enhance } from "$app/forms";
  import type { DeletionState } from "#lib/server/accounts/index.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let {
    deletion,
    canConfirm,
    now,
    error,
  }: { deletion: DeletionState; canConfirm: boolean; now: string; error: string | null } = $props();

  const format = (at: Date) =>
    new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(at);
  const asked = $derived(deletion.request);
  const from = $derived(
    format(asked === null ? new Date(new Date(now).getTime() + deletion.waitS * 1000) : new Date(asked.deletableFrom)),
  );
  const until = $derived(
    format(
      asked === null
        ? new Date(new Date(now).getTime() + (deletion.waitS + deletion.windowS) * 1000)
        : new Date(asked.expiresAt),
    ),
  );
  const begun = $derived(deletion.begun);
  const waitHours = $derived(Math.round(deletion.waitS / 3600));
</script>

{#if begun !== null}
  <Alert.Root role="region" aria-labelledby="deletion-begun-title">
    <Icon name="warning" size={16} />
    <Alert.Title id="deletion-begun-title">Deletion begun</Alert.Title>
    <Alert.Description class="flex flex-col gap-3">
      <p class="m-0">
        Some of what unset saved in your account may already be deleted, so this can't be cancelled. Your unset account
        itself is still active: unset doesn't go on by itself from here, only you can.
      </p>
      <p class="m-0">
        {#if begun.signInUntil !== null}
          To finish, sign out, sign in again and delete your account below within ten minutes. That works until
          <strong>{format(new Date(begun.signInUntil))}</strong>, unless you change how you confirm it's you. After
          that, deleting asks you to confirm it's you.
        {:else if canConfirm}
          To finish, delete your account below and confirm it's you.
        {:else}
          To finish, sign out, sign in again and delete your account below within ten minutes.
        {/if}
        If it stops again, do the same again. Once unset starts deleting what it keeps itself, you are signed out and unset
        finishes without you.
      </p>
    </Alert.Description>
  </Alert.Root>
{/if}
{#if asked !== null}
  <Alert.Root role="region" aria-labelledby="deletion-request-title">
    <Icon name="warning" size={16} />
    <Alert.Title id="deletion-request-title">Deletion requested</Alert.Title>
    <Alert.Description class="flex flex-col gap-3">
      <p class="m-0">
        Your unset account can be deleted from <strong>{from}</strong> until <strong>{until}</strong>. Then sign out,
        sign in again and delete it below within ten minutes. After {until} the request lapses{begun === null
          ? " and nothing is deleted"
          : ""}.
      </p>
      <p class="m-0">If you didn't ask for this, cancel it now. Any browser signed in to your account can.</p>
      <form method="POST" autocomplete="off" action={asOpened("?/cancelDeletion")} use:enhance>
        <input type="hidden" name="request" value={asked.id} />
        <Button type="submit" variant="outline"><Icon name="close" size={16} />Cancel the deletion request</Button>
      </form>
    </Alert.Description>
  </Alert.Root>
{:else if canConfirm && (begun === null || begun.signInUntil === null)}
  <section class="flex flex-col gap-2 rounded-lg border p-3 text-sm" aria-labelledby="cannot-confirm-title">
    <h3 id="cannot-confirm-title" class="m-0 font-medium">Can't confirm it's you?</h3>
    <p class="m-0 text-muted-foreground">
      If you can no longer use your passkey, authenticator app or email, you can ask to delete your account without
      them. To keep your account safe, it waits {waitHours} hours: if you ask now, it can be deleted from {from} until
      {until}. Then sign in again and delete it here. Every other browser signed in to your account is told, and any of
      them can cancel. After {until} the request lapses.
    </p>
    <form method="POST" autocomplete="off" action={asOpened("?/requestDeletion")} use:enhance>
      <Button type="submit" variant="outline"><Icon name="tabler:clock" size={16} />Request deletion</Button>
    </form>
  </section>
{/if}
{#if error !== null}
  <Alert.Root variant="destructive"><Alert.Description>{error}</Alert.Description></Alert.Root>
{/if}
