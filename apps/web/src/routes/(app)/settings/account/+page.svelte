<script lang="ts">
  import SignOutNote from "#lib/shell/sign-out-note.svelte";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { SHELL_TEXT } from "#lib/shell/nav.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  // Settings › Account: the member's identity, a link to their sign-in server, a copy of their data, signing out and
  // deleting the unset.sh account. Those three are plain forms, and a download starts only when its button is pressed.
  // With script, Delete stays off until the typed handle (or DID) matches and asks once more in a dialog. On `stepUp`
  // the page runs the confirm step and sends the same form once more; without script the step shows as plain forms.
  import { onMount } from "svelte";
  import { enhance } from "$app/forms";
  import { refreshAll } from "$app/navigation";
  import type { SubmitFunction } from "$app/forms";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import ConfirmWithoutScript from "#lib/components/confirm/confirm-without-script.svelte";
  import { confirmationOf, confirmsDeletion } from "#lib/account/confirm-delete.ts";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { Checkbox } from "@unset-sh/ui/components/ui/checkbox/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import NewMemberLimits from "#lib/components/settings/new-member-limits.svelte";
  import DeletionRequest from "#lib/components/settings/deletion-request.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  let confirmDialog = $state<ReturnType<typeof ConfirmDialog>>();

  const confirmation = $derived(data.account === null ? null : confirmationOf(data.account));
  /** Set by the passkey step when it did not finish; the server's own refusal otherwise. */
  let prompt = $state<string | null>(null);
  const deleteError = $derived(prompt ?? form?.deleteError ?? null);
  let deleteForm = $state<HTMLFormElement>();
  let typed = $state("");
  let clearRecords = $state(false);
  /** One that has begun takes what unset saved too; leaving the rest is the member's own choice. */
  let leaveRest = $state(false);
  const begun = $derived(data.deletion !== null && data.deletion.begun !== null);
  const recordsGo = $derived(begun ? !leaveRest : clearRecords);
  let asking = $state(false);
  const askFocus = focusReturn();
  let sure = false;
  const matches = $derived(data.account !== null && confirmsDeletion(typed, data.account));
  /** Delete waits for the typed text only once script runs; without it the server checks the text alone. */
  let scripted = $state(false);
  onMount(() => {
    scripted = true;
  });
  /** What the download's confirm step answered: null once confirmed, else why not; undefined until it is asked. */
  let exportAnswer = $state<string | null>();
  const EXPORT_CONFIRMED = "You can now download your unset data once.";
  /** The plain confirm forms' answer: after a refusal that asked for a confirmation, or one of their own posts. */
  const plainConfirm = $derived(
    form !== null && (form.stepUp === true || "sent" in form || "checked" in form || "error" in form)
      ? {
          ...("sent" in form ? { sent: form.sent === true } : {}),
          ...("checked" in form ? { checked: form.checked === true } : {}),
          ...("error" in form && typeof form.error === "string" ? { error: form.error } : {}),
        }
      : null,
  );
  const canConfirm = $derived(
    data.confirm !== null && (data.confirm.passkeys > 0 || data.confirm.authenticator || data.confirm.email !== null),
  );
  const requestError = $derived(form !== null && "requestError" in form ? String(form.requestError) : null);
  const serverHost = $derived(data.server === null ? null : new URL(data.server).host);
  // A second `stepUp` in a row is shown as the refusal it is, never another prompt.
  let stepping = false;
  const deleting: SubmitFunction = ({ cancel, submitter }) => {
    if (!sure && !stepping) {
      cancel();
      askFocus.from(submitter instanceof HTMLElement ? submitter : null);
      asking = true;
      return;
    }
    sure = false;
    prompt = null;
    return async ({ result, update }) => {
      if (result.type !== "failure" || result.data?.["stepUp"] !== true || stepping) {
        stepping = false;
        await update();
        if (result.type === "failure" && result.data?.["changed"] === true) {
          // What the member chose and typed was for what the page said before.
          typed = "";
          clearRecords = leaveRest = false;
          await refreshAll();
        }
        return;
      }
      stepping = true;
      const problem = (await confirmDialog?.ask("any", "account_deletion")) ?? null;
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

<svelte:head><title>{settingsTitle("/(app)/settings/account")}</title></svelte:head>

<ConfirmDialog bind:this={confirmDialog} methods={data.confirm} />
<Card.Root>
  <Card.Header>
    <Card.Title><h2>Your account</h2></Card.Title>
    <Card.Description>Your handle is set by your account provider, so it cannot be changed here.</Card.Description>
  </Card.Header>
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
          <dt class={term}>Account ID</dt>
          <dd class="m-0 min-w-0">
            <code class="font-mono text-sm break-all">{data.account.did}</code>
            <p class="m-0 mt-1 text-sm text-muted-foreground">
              Your permanent ID. It stays the same if your handle changes.
            </p>
          </dd>
        </div>
      </dl>
    {:else}
      <LoadProblem title="Your account details couldn't be loaded" />
    {/if}
  </Card.Content>
</Card.Root>

{#if data.trust?.limited === true}
  <NewMemberLimits trust={data.trust} />
{/if}

<Card.Root>
  <Card.Header>
    <Card.Title><h2>Password and email</h2></Card.Title>
    <Card.Description>
      Your password and email are kept by your account provider, the site where you type your password to sign in. It
      holds your whole account. Deleting the account there deletes it in every app you use it with.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.server !== null}
      <Button variant="outline" href="{data.server}/account" target="_blank" rel="noopener noreferrer"
        ><Icon name="external" size={16} />Change them on {serverHost}</Button
      >
    {:else}
      <p class="m-0 text-sm text-muted-foreground">
        We could not find your account provider just now. It is the site where you type your password to sign in.
      </p>
    {/if}
  </Card.Content>
</Card.Root>

<Card.Root id="your-data" role="region" aria-labelledby="your-data-title">
  <Card.Header>
    <Card.Title><h2 id="your-data-title">Your data</h2></Card.Title>
    <Card.Description>
      Your page and public cards are records in your own account, at your account provider, so other AT Protocol apps
      can read them and they move with you if you change provider. Cards for fewer people than everyone stay in a
      private space there. What unset itself keeps is listed under deleting your account, below.
    </Card.Description>
  </Card.Header>
  <Card.Content class={action}>
    <div class="flex flex-col gap-2">
      <p class="m-0 text-sm text-muted-foreground">
        What unset itself keeps about you, and what it saved in your private spaces, as one file: your sign-ins and the
        address each came from, passkeys, notifications, settings, plugins, chat details and private cards. Your
        pictures, messages and public records are not in it, nor are secrets such as sign-in codes. If something can't
        be read right now, the file says what is missing.
      </p>
      <p role="status" class="m-0 text-sm">
        {exportAnswer === null ? `Confirmed for the next five minutes. ${EXPORT_CONFIRMED}` : ""}
      </p>
    </div>
    <form method="POST" autocomplete="off" action={asOpened("/settings/account/export")} class="shrink-0">
      <Button type="submit" variant="outline"><Icon name="download" size={16} />Download your unset data</Button>
    </form>
  </Card.Content>
  {#if data.exportError !== null && exportAnswer !== null && !(data.exportStepUp && plainConfirm?.checked)}
    <Card.Content>
      <Alert.Root variant="destructive"
        ><Alert.Description>{exportAnswer ?? data.exportError}</Alert.Description></Alert.Root
      >
    </Card.Content>
  {/if}
  {#if data.exportSignInAgain}
    <Card.Content><SignInAgain next="/settings/account" /></Card.Content>
  {/if}
  {#if data.exportStepUp}
    <Card.Content>
      {#if scripted && !plainConfirm?.checked}
        <Button variant="outline" onclick={async () => (exportAnswer = await confirmDialog?.ask())}
          >Confirm it's you</Button
        >
      {:else}
        <ConfirmWithoutScript
          methods={data.confirm}
          answer={plainConfirm}
          then={EXPORT_CONFIRMED}
          query="export_error=export.passkey_required"
        />
      {/if}
    </Card.Content>
  {/if}
  {#if data.server !== null && data.account !== null}
    <Card.Content class={action}>
      <p class="m-0 text-sm text-muted-foreground">
        A copy of your public records as one file (a CAR file, the format AT Protocol tools read). Private cards are not
        in it.
      </p>
      <Button
        variant="outline"
        class="shrink-0"
        href="{data.server}/xrpc/com.atproto.sync.getRepo?did={encodeURIComponent(data.account.did)}"
        download="{data.account.handle ?? 'account'}.car"><Icon name="download" size={16} />Download a copy</Button
      >
    </Card.Content>
  {/if}
</Card.Root>

<Card.Root>
  <Card.Header><Card.Title><h2>Sign out</h2></Card.Title></Card.Header>
  <Card.Content>
    <form method="POST" autocomplete="off" action={asOpened("/logout")} class={action}>
      <SignOutNote />
      <Button type="submit" variant="outline" class="shrink-0"><Icon name="signout" size={16} />Sign out</Button>
    </form>
  </Card.Content>
</Card.Root>

<Card.Root role="region" aria-labelledby="delete-title">
  <Card.Header>
    <Card.Title><h2 id="delete-title">Delete your unset account</h2></Card.Title>
    <Card.Description>
      Removes what unset keeps about you and stops it using your account. Your main account is not deleted: it stays
      with your account provider.
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if data.deletion !== null}
      <div class="grid gap-4 text-sm sm:grid-cols-2">
        <div>
          <h3 class="font-medium">Deleted from unset</h3>
          <ul class="mt-1 list-disc ps-5 text-muted-foreground">
            {#each data.deletion.deleted as item (item)}
              <li>{item}</li>
            {/each}
          </ul>
        </div>
        <div>
          <h3 class="font-medium">Kept with your account provider</h3>
          <ul class="mt-1 list-disc ps-5 text-muted-foreground">
            {#each data.deletion.kept as item (item)}
              <li>{item}</li>
            {/each}
          </ul>
        </div>
      </div>
    {:else}
      <LoadProblem title="The list of what deleting removes couldn't be loaded" />
    {/if}
    <p class="m-0 text-sm text-muted-foreground">
      This cannot be undone. Signing in again later starts a new, empty unset account. Other apps and services on the
      network that copied your public page drop it on their own schedule; unset cannot remove those copies.
    </p>
    {#if confirmation !== null}
      {#if plainConfirm !== null && !data.exportStepUp}
        <ConfirmWithoutScript
          methods={data.confirm}
          answer={plainConfirm}
          then="Type your handle below and delete your account."
          purpose="account_deletion"
        />
      {/if}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("?/delete")}
        class="flex flex-col gap-4"
        bind:this={deleteForm}
        use:enhance={deleting}
      >
        {#if data.deletion !== null}
          <input type="hidden" name="begun" value={begun ? "yes" : "no"} />
        {/if}
        {#if begun}
          <div class="flex items-start gap-3 rounded-lg border p-3">
            <Checkbox id="delete-records" name="records" value="keep" bind:checked={leaveRest} class="mt-0.5" />
            <div class="flex flex-col gap-1">
              <Label for="delete-records">Leave the rest of what unset saved in my account</Label>
              <p class="m-0 text-sm text-muted-foreground">
                You asked to delete your page, cards, pictures, follows and friends too, and unset goes on with that. If
                you choose this, those not deleted yet stay in your account, public ones for everyone to see, and unset
                can't delete them later.
              </p>
            </div>
          </div>
        {:else}
          <div class="flex items-start gap-3 rounded-lg border p-3">
            <Checkbox id="delete-records" name="records" value="delete" bind:checked={clearRecords} class="mt-0.5" />
            <div class="flex flex-col gap-1">
              <Label for="delete-records">Also delete what unset saved in your account</Label>
              <p class="m-0 text-sm text-muted-foreground">
                Your page, cards, pictures, follows and friends, public and private. A notice to someone you no longer
                follow, or who no longer follows you, may stay. So do your main account and what other apps saved.
              </p>
            </div>
          </div>
        {/if}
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
            bind:value={typed}
            aria-invalid={deleteError !== null ? true : undefined}
            aria-describedby={deleteError !== null ? "delete-error" : undefined}
          />
          {#if deleteError !== null}
            <Field.Error id="delete-error">{deleteError}</Field.Error>
          {/if}
        </Field.Field>
        <div>
          <Button
            type="submit"
            variant="destructive"
            class="disabled:border disabled:border-dashed disabled:border-destructive disabled:opacity-100"
            disabled={scripted && !matches}><Icon name="delete" size={16} />Delete my unset account</Button
          >
        </div>
      </form>
      {#if data.deletion !== null}
        <DeletionRequest deletion={data.deletion} {canConfirm} now={data.now} error={requestError} />
      {/if}
      {#if form?.signInAgain}
        <form method="POST" autocomplete="off" action={asOpened("/logout")}>
          <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out to sign in again</Button>
          <SignOutNote />
        </form>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>

<AlertDialog.Root bind:open={asking}>
  <AlertDialog.Content onCloseAutoFocus={askFocus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>Delete your unset account for good?</AlertDialog.Title>
      <AlertDialog.Description>
        {recordsGo
          ? "Your unset account goes, and so do your page, cards, pictures, follows and friends in your account. Nobody can bring them back."
          : begun
            ? "Your unset account goes. What isn't deleted yet of your page, cards, pictures, follows and friends stays with your account provider."
            : data.deletion === null
              ? "Your unset account goes. Your page, cards and pictures stay with your account provider, unless deleting them has already begun."
              : "Your unset account goes. Your page, cards and pictures stay with your account provider."}
        {SHELL_TEXT.signOutNote}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep my account</AlertDialog.Cancel>
      <AlertDialog.Action
        variant="destructive"
        onclick={() => {
          asking = false;
          sure = true;
          deleteForm?.requestSubmit();
        }}>Delete for good</AlertDialog.Action
      >
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
