<!--
  "Confirm it's you" as plain forms, for a browser without script: the confirm dialog's codes (an authenticator app, an
  email, a backup code) posted to the page's own confirmCodeSend and codeCheck actions (lib/server/passkey-check.ts),
  each answer a page load. A passkey needs script, so it is only named. `answer` is the page's `form` after one of those
  actions, or after the action that asked for the confirmation (`stepUp`); the page shows this only then.
-->
<script lang="ts">
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import type { CodeMethod, ConfirmMethods } from "#lib/passkey/confirm.ts";

  let {
    methods,
    answer,
    then,
    deletionCode = false,
  }: {
    methods: ConfirmMethods | null;
    answer: { sent?: boolean; checked?: boolean; error?: string } | null;
    /** What the member does once confirmed, as the page says it. */
    then: string;
    deletionCode?: boolean;
  } = $props();

  const LABELS: Record<CodeMethod, string> = {
    authenticator: "Code from your authenticator app",
    email: "Security code from your email",
    backup: "Backup code",
  };
  const ways = $derived(
    methods === null
      ? []
      : ([
          ...(methods.authenticator ? ["authenticator"] : []),
          ...(methods.email !== null ? ["email"] : []),
          ...(methods.backupCodes > 0 ? ["backup"] : []),
        ] as CodeMethod[]),
  );
  const byAccountEmail = $derived(deletionCode && ways.length === 0 && (methods?.passkeys ?? 0) > 0);
</script>

<section aria-labelledby="confirm-plain-title" class="flex flex-col gap-3 rounded-lg border p-4">
  <h3 id="confirm-plain-title" class="font-medium">Confirm it's you</h3>
  {#if answer?.checked}
    <p role="status" class="m-0 text-sm">Confirmed for the next five minutes. {then}</p>
  {:else}
    {#if answer?.error}
      <Alert.Root variant="destructive"><Alert.Description>{answer.error}</Alert.Description></Alert.Root>
    {:else if answer?.sent && byAccountEmail}
      <p role="status" class="m-0 text-sm">
        A code is on its way to the email your sign-in server has confirmed. It works for ten minutes.
      </p>
    {:else if answer?.sent && methods?.email}
      <p role="status" class="m-0 text-sm">A code is on its way to {methods.email}. It works for ten minutes.</p>
    {/if}
    {#if byAccountEmail}
      <p class="m-0 text-sm text-muted-foreground">
        Confirming with a passkey needs JavaScript. Instead, Unset can email a code to the address your sign-in server
        has confirmed.
      </p>
      <form method="POST" action="?/deletionCodeSend">
        <Button type="submit" variant="outline">Email me a code</Button>
      </form>
      <form method="POST" action="?/deletionCodeCheck" class="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Field.Field class="grow">
          <Field.Label for="confirm-plain-deletion">Security code from your email</Field.Label>
          <Input
            id="confirm-plain-deletion"
            name="code"
            autocomplete="one-time-code"
            inputmode="numeric"
            placeholder="123 456"
            required
          />
        </Field.Field>
        <Button type="submit" class="shrink-0">Verify code</Button>
      </form>
    {:else if ways.length === 0}
      <p class="m-0 text-sm text-muted-foreground">
        Confirming with a passkey needs JavaScript. Turn it on for unset.sh, or add an authenticator app or an email for
        codes in Settings › Security.
      </p>
    {/if}
    {#if methods?.email}
      <form method="POST" action="?/confirmCodeSend">
        <Button type="submit" variant="outline">Email me a code</Button>
      </form>
    {/if}
    {#each ways as method (method)}
      <form method="POST" action="?/codeCheck" class="flex flex-col gap-2 sm:flex-row sm:items-end">
        <input type="hidden" name="method" value={method} />
        <Field.Field class="grow">
          <Field.Label for="confirm-plain-{method}">{LABELS[method]}</Field.Label>
          <Input
            id="confirm-plain-{method}"
            name="code"
            autocomplete="one-time-code"
            inputmode={method === "backup" ? "text" : "numeric"}
            placeholder={method === "backup" ? "xxxxx-xxxxx" : "123 456"}
            required
          />
        </Field.Field>
        <Button type="submit" class="shrink-0">Verify code</Button>
      </form>
    {/each}
  {/if}
</section>
