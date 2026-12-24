<!--
  "Confirm it's you": the step a sensitive action asks for (`passkey_required`), by passkey, authenticator code, email
  code or backup code. A page calls `ask()` and sends its form again once it answers null; `ask("strong")` for an action a
  code by email does not confirm offers none and says why. `ask("any", "account_deletion")` says that it is to delete the
  account, which no other confirmation does. When only a passkey is left, or for `ask("passkey")`, the
  browser's prompt runs with no dialog; if the passkey is not used, the dialog asks again with a button that runs it. Focus returns as focus-return.ts describes, to what had it when `ask()` was called. The page's actions must include those in lib/server/passkey-check.ts.
-->
<script lang="ts">
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import {
    type Accepts,
    type CodeMethod,
    type ConfirmMethods,
    confirmCode,
    confirmPasskey,
    PASSKEY_TEXT,
    passkeysSupported,
    sendConfirmCode,
  } from "#lib/passkey/confirm.ts";
  import { focusReturn } from "./focus-return.ts";

  let { methods, chatReset = null }: { methods: ConfirmMethods | null; chatReset?: string | null } = $props();

  const CANCELLED = "Nothing was confirmed. Try again when you're ready.";
  const LABELS: Record<CodeMethod, string> = {
    authenticator: "Code from your authenticator app",
    email: "Security code",
    backup: "Backup code",
  };

  let open = $state(false);
  let accepts = $state<Accepts>("any");
  let purpose = $state<"account_deletion" | null>(null);
  let mode = $state<"choose" | "passkey" | CodeMethod>("choose");
  let code = $state("");
  let problem = $state<string | null>(null);
  let note = $state<string | null>(null);
  let busy = $state(false);
  let settle: ((answer: string | null) => void) | null = null;
  const focus = focusReturn();

  const email = $derived(accepts === "any" ? (methods?.email ?? null) : null);
  const only = $derived(
    accepts === "passkey" || methods === null || (methods.passkeys > 0 && !methods.authenticator && email === null),
  );
  /** Said only to one who gets codes by email, and so would look for them. */
  const notByEmail = $derived(accepts === "strong" && methods !== null && methods.email !== null);

  /** Null once this session is confirmed; otherwise the text the page shows. */
  export async function ask(by: Accepts = "any", to: "account_deletion" | null = null): Promise<string | null> {
    focus.from();
    accepts = by;
    purpose = to;
    code = "";
    note = null;
    problem = null;
    mode = "choose";
    if (only) {
      const missed = await confirmPasskey({ chatReset, purpose });
      if (missed === null || !passkeysSupported()) return missed;
      problem = missed === PASSKEY_TEXT.cancelled ? null : missed;
      mode = "passkey";
    }
    open = true;
    return new Promise((resolve) => (settle = resolve));
  }

  function finish(answer: string | null) {
    open = false;
    settle?.(answer);
    settle = null;
  }

  async function usePasskey() {
    busy = true;
    problem = await confirmPasskey({ chatReset, purpose });
    busy = false;
    if (problem === null) finish(null);
  }

  async function sendEmail() {
    busy = true;
    problem = await sendConfirmCode();
    busy = false;
    if (problem !== null) return;
    note = mode === "email" ? "New code sent. Use the newest code." : null;
    mode = "email";
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (mode === "choose" || mode === "passkey") return;
    busy = true;
    problem = await confirmCode(mode, code, { chatReset, purpose });
    busy = false;
    if (problem === null) finish(null);
  }
</script>

<Dialog.Root bind:open onOpenChange={(now) => !now && finish(CANCELLED)}>
  <Dialog.Content class="sm:max-w-md" onCloseAutoFocus={focus.restore}>
    <Dialog.Header>
      <Dialog.Title>{mode === "passkey" ? "Please use your passkey" : "Confirm it's you"}</Dialog.Title>
      <Dialog.Description>
        {#if mode === "passkey"}
          Your passkey wasn't used, so nothing was confirmed yet. Use it to go on.
        {:else if mode === "email" && email !== null}
          Enter the security code unset sent to {email}.
        {:else if mode === "authenticator"}
          Open your authenticator app and enter the code it shows for unset.
        {:else if mode === "backup"}
          Enter one of the backup codes you saved. Each one works once.
        {:else}
          {purpose === "account_deletion"
            ? "Choose how to confirm that you want to delete your unset account."
            : "Choose how to confirm this action."}
        {/if}
        {#if purpose === "account_deletion" && mode !== "choose"}
          This confirms that you want to delete your unset account.
        {/if}
        {#if notByEmail && (mode === "choose" || mode === "passkey")}
          A code by email isn't enough to change how you confirm it's you.
        {/if}
      </Dialog.Description>
    </Dialog.Header>
    {#if mode === "passkey"}
      <Button onclick={usePasskey} disabled={busy}>Use your passkey</Button>
    {:else if mode === "choose" && methods !== null}
      <div class="grid gap-2">
        {#if methods.passkeys > 0}
          <Button onclick={usePasskey} disabled={busy}>Use a passkey</Button>
        {/if}
        {#if methods.authenticator}
          <Button variant="outline" onclick={() => (mode = "authenticator")}>Use your authenticator app</Button>
        {/if}
        {#if email !== null}
          <Button variant="outline" onclick={sendEmail} disabled={busy}>Email me a code</Button>
        {/if}
        {#if methods.backupCodes > 0}
          <Button variant="ghost" onclick={() => (mode = "backup")}>Use a backup code</Button>
        {/if}
      </div>
    {:else if mode !== "choose"}
      <form class="grid gap-3" onsubmit={submit}>
        <Field.Field>
          <Field.Label for="confirm-code">{LABELS[mode]}</Field.Label>
          <Input
            id="confirm-code"
            bind:value={code}
            autocomplete="one-time-code"
            inputmode={mode === "backup" ? "text" : "numeric"}
            placeholder={mode === "backup" ? "xxxxx-xxxxx" : "123 456"}
            aria-invalid={problem !== null}
            aria-describedby="confirm-problem"
            required
          />
        </Field.Field>
        {#if mode === "email"}
          <Button type="button" variant="ghost" onclick={sendEmail} disabled={busy}>Send another code</Button>
        {/if}
        <Button type="submit" disabled={busy || code.trim() === ""}>Verify code</Button>
        <Button type="button" variant="ghost" onclick={() => ((mode = "choose"), (problem = null))}>Back</Button>
      </form>
    {/if}
    <!-- Always on the page, so a change of its text is read out. -->
    <p id="confirm-problem" role="status" class="m-0 text-sm">{problem ?? note ?? ""}</p>
  </Dialog.Content>
</Dialog.Root>
