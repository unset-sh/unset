<script lang="ts">
  // Settings › Account: who the member is, where their password lives, signing out, and deleting their unset.sh
  // account; deleting the AT Protocol account itself is the sign-in server's. There is no "sign out everywhere".
  // Sign out and Delete are plain forms that post with no script. Deleting asks the member to type their handle (or
  // their DID when no handle verifies), which the server checks again. A member with a passkey confirms it first: on
  // `stepUp` the page runs that step (#lib/passkey/confirm.ts) and sends the same form once more.
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import { confirmationOf } from "#lib/account/confirm-delete.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  let confirmDialog = $state<ConfirmDialog>();

  const confirmation = $derived(data.account === null ? null : confirmationOf(data.account));
  /** Set by the passkey step when it did not finish; the server's own refusal otherwise. */
  let prompt = $state<string | null>(null);
  const deleteError = $derived(prompt ?? form?.deleteError ?? null);
  let deleteForm = $state<HTMLFormElement>();
  // A second `stepUp` in a row is shown as the refusal it is, never another prompt.
  let stepping = false;
  const deleting: SubmitFunction = () => {
    prompt = null;
    return async ({ result, update }) => {
      if (result.type !== "failure" || result.data?.["stepUp"] !== true || stepping) {
        stepping = false;
        return update();
      }
      stepping = true;
      const problem = (await confirmDialog?.ask()) ?? null;
      if (problem !== null) {
        prompt = problem;
        stepping = false;
        return;
      }
      deleteForm?.requestSubmit();
    };
  };

  const row = "grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-4";
  const term = "font-mono text-xs leading-6 tracking-wider text-muted-foreground uppercase";
  const action =
    "flex flex-col items-start gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6";
</script>

<svelte:head><title>Account · Unset</title></svelte:head>

<ConfirmDialog bind:this={confirmDialog} methods={data.confirm} />
<h1 class="sr-only">Account</h1>
<Card.Root>
  <Card.Header><Card.Title><h2>Your account</h2></Card.Title></Card.Header>
  <Card.Content>
    {#if data.account !== null}
      <dl class="m-0 divide-y">
        <div class={row}>
          <dt class={term}>Handle</dt>
          <dd class="m-0 min-w-0">
            {#if data.account.handle !== null}
              <code class="font-mono text-sm [overflow-wrap:anywhere]">@{data.account.handle}</code>
            {:else}
              <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                <Icon name="warning" size={16} />Your handle could not be confirmed just now.
              </span>
            {/if}
          </dd>
        </div>
        <div class={row}>
          <dt class={term}>DID</dt>
          <dd class="m-0 min-w-0"><code class="font-mono text-sm break-all">{data.account.did}</code></dd>
        </div>
      </dl>
    {:else}
      <Alert.Root variant="destructive"><Alert.Description>{data.error}</Alert.Description></Alert.Root>
    {/if}
  </Card.Content>
</Card.Root>

<Card.Root>
  <Card.Header>
    <Card.Title><h2>Password and email</h2></Card.Title>
    <Card.Description>
      Your password and email are on your sign-in server, which also holds your whole AT Protocol account. Deleting that
      account there deletes it for every app you use with it.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    <Button variant="outline" disabled><Icon name="external" size={16} />Your sign-in server, coming soon</Button>
  </Card.Content>
</Card.Root>

<Card.Root>
  <Card.Header><Card.Title><h2>Sign out</h2></Card.Title></Card.Header>
  <Card.Content>
    <form method="POST" action="/logout" class={action}>
      <p class="m-0 text-sm text-muted-foreground">Signs this browser out of unset.sh.</p>
      <Button type="submit" variant="outline" class="shrink-0"><Icon name="signout" size={16} />Sign out</Button>
    </form>
  </Card.Content>
</Card.Root>

<Card.Root role="region" aria-labelledby="delete-title">
  <Card.Header>
    <Card.Title><h2 id="delete-title">Delete your unset.sh account</h2></Card.Title>
    <Card.Description>
      Removes what unset.sh keeps about you and ends its access to your AT Protocol account. Your AT Protocol account
      and its records stay on your sign-in server.
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <div class="grid gap-4 text-sm sm:grid-cols-2">
      <div>
        <h3 class="font-medium">Deleted from unset.sh</h3>
        <ul class="mt-1 list-disc ps-5 text-muted-foreground">
          <li>Your unset.sh account, passkeys and signed-in browsers</li>
          <li>Your notifications</li>
          <li>Your chat account, which is closed</li>
          <li>unset.sh's access to your AT Protocol account</li>
        </ul>
      </div>
      <div>
        <h3 class="font-medium">Kept on your sign-in server</h3>
        <ul class="mt-1 list-disc ps-5 text-muted-foreground">
          <li>Your AT Protocol account, handle and password</li>
          <li>Your profile, pages and cards, public and private</li>
          <li>Your pictures</li>
        </ul>
      </div>
    </div>
    <p class="m-0 text-sm text-muted-foreground">
      This cannot be undone. Signing in again later starts a new, empty unset.sh account.
    </p>
    {#if confirmation !== null}
      <form method="POST" action="?/delete" class="flex flex-col gap-4" bind:this={deleteForm} use:enhance={deleting}>
        <Field.Field data-invalid={deleteError !== null ? true : undefined}>
          <Field.Label for="delete-confirm">
            To confirm, type <code class="font-mono [overflow-wrap:anywhere]">{confirmation}</code>
          </Field.Label>
          <Input
            id="delete-confirm"
            name="confirm"
            type="text"
            autocomplete="off"
            autocapitalize="none"
            spellcheck={false}
            maxlength={512}
            required
            aria-invalid={deleteError !== null ? true : undefined}
            aria-describedby={deleteError !== null ? "delete-error" : undefined}
          />
          {#if deleteError !== null}
            <Field.Error id="delete-error">{deleteError}</Field.Error>
          {/if}
        </Field.Field>
        <div>
          <Button type="submit" variant="destructive"><Icon name="delete" size={16} />Delete my unset.sh account</Button
          >
        </div>
      </form>
      {#if form?.signInAgain}
        <form method="POST" action="/logout">
          <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out to sign in again</Button>
        </form>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>
