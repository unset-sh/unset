<!--
  Settings › Security's other ways to confirm: an authenticator app with backup codes, and an email for codes. Forms post
  to the actions in lib/server/confirm-methods.ts; on `stepUp` this runs `ask` and sends the form again once. The app's
  secret and backup codes are shown only here, once.
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { enhance } from "$app/forms";
  import { onMount } from "svelte";
  import type { SubmitFunction } from "$app/forms";
  import { type Accepts, acceptsOf, type ConfirmMethods } from "#lib/passkey/confirm.ts";

  let { methods, ask }: { methods: ConfirmMethods | null; ask: (accepts: Accepts) => Promise<string | null> } =
    $props();

  let problem = $state<string | null>(null);
  let status = $state("");
  let busy = $state(false);
  let started = $state<{ uri: string; secret: string; backupCodes: readonly string[] } | null>(null);
  let codes = $state<readonly string[] | null>(null);
  // New backup codes replace every old one, so the first press only asks.
  let replacing = $state(false);
  let pendingEmail = $state<string | null>(null);
  let stepping = false;
  // onMount runs only in the browser, so without script every form below stays disabled, as the note at the foot says.
  let ready = $state(false);
  onMount(() => (ready = true));

  /** One form's answer: a fresh confirmation when asked, the refusal's text, or `done` with the answer's data. */
  function act(done: (data: Record<string, unknown>) => void): SubmitFunction {
    return ({ formElement }) => {
      busy = true;
      problem = null;
      status = "";
      return async ({ result, update }) => {
        busy = false;
        if (result.type === "failure" && result.data?.["stepUp"] === true && !stepping) {
          stepping = true;
          const asked = await ask(acceptsOf(result.data));
          if (asked === null) return formElement.requestSubmit();
          problem = asked;
          stepping = false;
          return;
        }
        stepping = false;
        if (result.type === "failure") {
          const text: unknown = result.data?.["methodError"];
          problem = typeof text === "string" ? text : "That didn't work. Try again.";
          return;
        }
        if (result.type === "success") done(result.data ?? {});
        await update({ reset: false });
      };
    };
  }
</script>

<Card.Root class="w-full" role="region" aria-labelledby="methods-title">
  <Card.Header>
    <Card.Title><h2 id="methods-title">Other ways to confirm</h2></Card.Title>
    <Card.Description>
      unset asks you to confirm it's you before sensitive actions, like opening Messages on a new browser or deleting
      your account. Besides a passkey, you can use an authenticator app or a code sent to an email address. Once you
      have a passkey or an authenticator app, changing these takes one of them or a backup code.
    </Card.Description>
  </Card.Header>
  <Card.Content class="grid gap-6">
    {#if methods === null}
      <Alert.Root variant="destructive"
        ><Alert.Description>Your ways to confirm could not be read right now. Reload to try again.</Alert.Description
        ></Alert.Root
      >
    {:else}
      <fieldset disabled={!ready} class="m-0 grid min-w-0 gap-6 border-0 p-0">
        <section class="grid gap-3" aria-labelledby="app-title">
          <h3 id="app-title" class="m-0 font-medium">Authenticator app</h3>
          {#if methods.authenticator}
            <p class="m-0 text-sm text-muted-foreground">
              Connected. {methods.backupCodes} backup {methods.backupCodes === 1 ? "code" : "codes"} left.
            </p>
            {#if codes !== null}
              <div class="grid gap-2 rounded-md border p-3">
                <p class="m-0 text-sm font-medium">Your new backup codes</p>
                <p class="m-0 text-sm text-muted-foreground">
                  Save them somewhere safe. Each works once, and your old codes no longer work.
                </p>
                <ul class="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-sm">
                  {#each codes as code (code)}<li>{code}</li>{/each}
                </ul>
              </div>
            {/if}
            {#if replacing}
              <div class="grid gap-2 rounded-md border p-3" role="group" aria-labelledby="replace-codes-title">
                <p id="replace-codes-title" class="m-0 text-sm font-medium">Replace your backup codes?</p>
                <p class="m-0 text-sm text-muted-foreground">
                  Your {methods.backupCodes} remaining {methods.backupCodes === 1 ? "code stops" : "codes stop"} working as
                  soon as the new ones are made.
                </p>
                <div class="flex flex-wrap gap-2">
                  <form
                    method="POST"
                    autocomplete="off"
                    action={asOpened("?/backupNew")}
                    use:enhance={act((data) => ((codes = data["backupCodes"] as string[]), (replacing = false)))}
                  >
                    <Button type="submit" variant="destructive" disabled={busy}>Make new codes</Button>
                  </form>
                  <Button type="button" variant="outline" disabled={busy} onclick={() => (replacing = false)}
                    >Keep my codes</Button
                  >
                </div>
              </div>
            {/if}
            <div class="flex flex-wrap gap-2">
              {#if !replacing}
                <Button type="button" variant="outline" disabled={busy} onclick={() => (replacing = true)}
                  >New backup codes</Button
                >
              {/if}
              <form
                method="POST"
                autocomplete="off"
                action={asOpened("?/authRemove")}
                use:enhance={act(() => ((codes = null), (status = "Authenticator app removed.")))}
              >
                <Button type="submit" variant="outline" disabled={busy}>Remove app</Button>
              </form>
            </div>
          {:else if started !== null}
            <p class="m-0 text-sm">
              Add unset to your authenticator app, then enter its code. On this device,
              <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an otpauth: link, which the member's app opens -->
              <a href={started.uri} class="underline">open it in your app</a>; elsewhere, type this setup key:
            </p>
            <code class="rounded-md bg-muted p-3 font-mono text-sm break-all">{started.secret}</code>
            <div class="grid gap-2 rounded-md border p-3">
              <p class="m-0 text-sm font-medium">Backup codes</p>
              <p class="m-0 text-sm text-muted-foreground">
                Save these somewhere safe. If you lose your phone, each one confirms once.
              </p>
              <ul class="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-sm">
                {#each started.backupCodes as code (code)}<li>{code}</li>{/each}
              </ul>
            </div>
            <form
              method="POST"
              autocomplete="off"
              action={asOpened("?/authFinish")}
              class="grid gap-2 sm:max-w-xs"
              use:enhance={act(() => ((started = null), (status = "Authenticator app connected.")))}
            >
              <Field.Field>
                <Field.Label for="app-code">Code from your app</Field.Label>
                <Input
                  id="app-code"
                  name="code"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  placeholder="123 456"
                  required
                />
              </Field.Field>
              <Button type="submit" disabled={busy}>Verify code</Button>
            </form>
          {:else}
            <p class="m-0 text-sm text-muted-foreground">Not set up. Use any app that shows six-digit codes.</p>
            <form
              method="POST"
              autocomplete="off"
              action={asOpened("?/authStart")}
              use:enhance={act((data) => (started = data["authenticator"] as typeof started))}
            >
              <Button type="submit" variant="outline" disabled={busy}>Connect an authenticator app</Button>
            </form>
          {/if}
        </section>

        <section class="grid gap-3" aria-labelledby="email-title">
          <h3 id="email-title" class="m-0 font-medium">Email for codes</h3>
          {#if pendingEmail !== null}
            <p class="m-0 text-sm">Enter the security code unset sent to {pendingEmail}.</p>
            <form
              method="POST"
              autocomplete="off"
              action={asOpened("?/emailVerify")}
              class="grid gap-2 sm:max-w-xs"
              use:enhance={act(() => ((pendingEmail = null), (status = "Email for codes saved.")))}
            >
              <Field.Field>
                <Field.Label for="email-code">Security code</Field.Label>
                <Input
                  id="email-code"
                  name="code"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  placeholder="Enter the latest code"
                  required
                />
              </Field.Field>
              <Button type="submit" disabled={busy}>Verify code</Button>
            </form>
            <form
              method="POST"
              autocomplete="off"
              action={asOpened("?/emailStart")}
              use:enhance={act(() => (status = "New code sent. Use the newest code."))}
            >
              <input type="hidden" name="email" value={pendingEmail} />
              <Button type="submit" variant="ghost" disabled={busy}>Send another code</Button>
            </form>
          {:else}
            <p class="m-0 text-sm text-muted-foreground">
              {methods.email === null ? "Not set up." : `Codes go to ${methods.email}.`} This does not change your account
              provider's email.
            </p>
            <form
              method="POST"
              autocomplete="off"
              action={asOpened("?/emailStart")}
              class="flex flex-col gap-2 sm:flex-row sm:items-end"
              use:enhance={act((data) => (pendingEmail = data["emailSent"] as string))}
            >
              <Field.Field class="sm:flex-1">
                <Field.Label for="security-email"
                  >{methods.email === null ? "Email address" : "New email address"}</Field.Label
                >
                <Input
                  id="security-email"
                  name="email"
                  type="email"
                  autocomplete="off"
                  placeholder="you@example.com"
                  required
                />
              </Field.Field>
              <Button type="submit" variant="outline" disabled={busy}>Send a code</Button>
            </form>
            {#if methods.email !== null}
              <form
                method="POST"
                autocomplete="off"
                action={asOpened("?/emailRemove")}
                use:enhance={act(() => (status = "Email for codes removed."))}
              >
                <Button type="submit" variant="ghost" disabled={busy}>Stop sending codes by email</Button>
              </form>
            {/if}
          {/if}
        </section>
      </fieldset>
    {/if}
    {#if problem !== null}<Alert.Root variant="destructive" role="alert"
        ><Alert.Description>{problem}</Alert.Description></Alert.Root
      >{/if}
    <!-- Always on the page, so a change of its text is read out. -->
    <p role="status" class="m-0 text-sm">{status}</p>
    <noscript><p class="m-0 text-sm text-muted-foreground">Changing these needs JavaScript.</p></noscript>
  </Card.Content>
</Card.Root>
