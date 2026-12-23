<!--
  Settings › Account's deletion request: for a member who has a way to confirm and can no longer use it. Before asking,
  it says when deletion would become possible and when the request would lapse; once asked, it shows those times and a
  cancel button, on every browser the member is signed in on.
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
  const waitHours = $derived(Math.round(deletion.waitS / 3600));
</script>

{#if asked?.begun}
  <Alert.Root role="region" aria-labelledby="deletion-request-title">
    <Icon name="warning" size={16} />
    <Alert.Title id="deletion-request-title">Deletion begun</Alert.Title>
    <Alert.Description>
      <p class="m-0">
        Some of what unset saved in your account may already be deleted, so this can no longer be cancelled. It doesn't
        finish by itself: only you can finish it. Sign out, sign in again and delete your account below within ten
        minutes. If that doesn't finish either, do the same again, as often as you need.
      </p>
    </Alert.Description>
  </Alert.Root>
{:else if asked !== null}
  <Alert.Root role="region" aria-labelledby="deletion-request-title">
    <Icon name="warning" size={16} />
    <Alert.Title id="deletion-request-title">Deletion requested</Alert.Title>
    <Alert.Description class="flex flex-col gap-3">
      <p class="m-0">
        Your unset account can be deleted from <strong>{from}</strong> until <strong>{until}</strong>. Then sign out,
        sign in again and delete it below within ten minutes. After {until} the request lapses and nothing is deleted.
      </p>
      <p class="m-0">If you didn't ask for this, cancel it now. Any browser signed in to your account can.</p>
      <form method="POST" autocomplete="off" action={asOpened("?/cancelDeletion")} use:enhance>
        <input type="hidden" name="request" value={asked.id} />
        <Button type="submit" variant="outline"><Icon name="close" size={16} />Cancel the deletion request</Button>
      </form>
    </Alert.Description>
  </Alert.Root>
{:else if canConfirm}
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
