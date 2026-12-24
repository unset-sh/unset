<script lang="ts">
  // Setup › Confirmations › Email: "Where should codes go?", then "Check your inbox" for the code unset sent, with
  // "Send another code" and the refusal under the field. Both steps are plain forms; with script they stay on the page.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import type { SubmitFunction } from "$app/forms";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();

  /** The address a code went to: set by the last send, kept while the member types the code. */
  let sentTo = $state<string | null>(null);
  let resent = $state(false);
  /** Back from the code: the address field again, even when the address came from a form with no script. */
  let editing = $state(false);
  let busy = $state(false);
  const address = $derived(editing ? null : (sentTo ?? (form && "emailSent" in form ? form.emailSent : null)));
  const error = $derived(form && "methodError" in form ? form.methodError : null);

  const sending: SubmitFunction = () => {
    busy = true;
    return async ({ result, update }) => {
      busy = false;
      if (result.type === "success") {
        resent = sentTo !== null && !editing;
        editing = false;
        sentTo = (result.data?.["emailSent"] as string | undefined) ?? sentTo;
      }
      await update({ reset: false });
    };
  };
  const verifying: SubmitFunction = () => {
    busy = true;
    resent = false;
    return async ({ update }) => {
      busy = false;
      await update({ reset: false });
    };
  };
</script>

{#if address === null}
  <SetupPage
    eyebrow="Confirmations · Email"
    title="Where should codes go?"
    description="unset can send a code here when you need to confirm an action."
  >
    <form
      id="send"
      method="POST"
      autocomplete="off"
      action={asOpened("?/send")}
      use:enhance={sending}
      class="grid gap-2"
    >
      <Field.Field>
        <Field.Label for="security-email">Email address</Field.Label>
        <Input
          id="security-email"
          name="email"
          type="email"
          autocomplete="off"
          placeholder="you@example.com"
          aria-invalid={error !== null}
          aria-describedby="email-note"
          required
        />
        {#if error !== null}<Field.Error>{error}</Field.Error>{/if}
      </Field.Field>
      <p id="email-note" class="m-0 text-sm text-muted-foreground">
        This does not change your account provider's email-confirmation status.
      </p>
    </form>
    {#snippet actions()}
      <Button type="submit" form="send" class="h-12" disabled={busy}>Send a code</Button>
      <Button href={resolve("/setup/confirm")} variant="ghost" class="h-12">Back</Button>
    {/snippet}
  </SetupPage>
{:else}
  <SetupPage
    eyebrow="Confirmations · Email code"
    title="Check your inbox"
    description="Enter the security code unset sent to {address}."
  >
    <form id="verify" method="POST" autocomplete="off" action={asOpened("?/verify")} use:enhance={verifying}>
      <Field.Field>
        <Field.Label for="email-code">Security code</Field.Label>
        <Input
          id="email-code"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          placeholder="Enter the latest code"
          aria-invalid={error !== null}
          required
        />
        {#if error !== null}<Field.Error>{error}</Field.Error>{/if}
      </Field.Field>
    </form>
    <p role="status" class="m-0 text-sm">{resent ? "New code sent. Use the newest code." : ""}</p>
    <form method="POST" autocomplete="off" action={asOpened("?/send")} use:enhance={sending} class="grid">
      <input type="hidden" name="email" value={address} />
      <Button type="submit" variant="ghost" class="h-12" disabled={busy}>Send another code</Button>
    </form>
    {#snippet actions()}
      <Button type="submit" form="verify" class="h-12" disabled={busy}>Verify code</Button>
      <Button variant="ghost" class="h-12" onclick={() => ((sentTo = null), (editing = true))}>Back</Button>
    {/snippet}
  </SetupPage>
{/if}
