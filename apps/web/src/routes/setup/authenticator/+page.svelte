<script lang="ts">
  // Setup › Confirmations › Authenticator: the page asks for a setup key as it opens (a POST, so a reload or a link
  // preview never makes one), shows it with the backup codes, and takes the app's first code. With no script, a
  // button asks for the key instead.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import type { SubmitFunction } from "$app/forms";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();

  type Started = { uri: string; secret: string; backupCodes: readonly string[] };
  let started = $state<Started | null>(null);
  let startForm = $state<HTMLFormElement>();
  let busy = $state(false);
  const error = $derived(form && "methodError" in form ? form.methodError : null);
  onMount(() => startForm?.requestSubmit());

  const starting: SubmitFunction =
    () =>
    async ({ result, update }) => {
      if (result.type === "success") started = (result.data?.["authenticator"] as Started | undefined) ?? null;
      await update({ reset: false });
    };
  const verifying: SubmitFunction = () => {
    busy = true;
    return async ({ update }) => {
      busy = false;
      await update({ reset: false });
    };
  };
  const shown = $derived(started ?? (form && "authenticator" in form ? form.authenticator : null));
</script>

<SetupPage
  eyebrow="Confirmations · Authenticator"
  title="Connect an authenticator"
  description="Add unset to your authenticator app, then enter its code."
>
  {#if shown !== null}
    <div class="grid gap-2 rounded-md bg-muted p-4">
      <p class="m-0 font-medium">Setup key</p>
      <code class="font-mono text-sm break-all">{shown.secret}</code>
      <p class="m-0 text-sm text-muted-foreground">
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an otpauth: link, which the member's app opens -->
        Type it into your app, or <a href={shown.uri} class="underline">open it in your app</a> on this device.
      </p>
    </div>
    <div class="grid gap-2 rounded-md border p-4">
      <p class="m-0 font-medium">Backup codes</p>
      <p class="m-0 text-sm text-muted-foreground">
        Save these somewhere safe. If you lose your phone, each one works once.
      </p>
      <ul class="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-sm">
        {#each shown.backupCodes as code (code)}<li>{code}</li>{/each}
      </ul>
    </div>
    <form id="verify" method="POST" autocomplete="off" action={asOpened("?/finish")} use:enhance={verifying}>
      <Field.Field>
        <Field.Label for="app-code">Code from your app</Field.Label>
        <Input
          id="app-code"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          placeholder="123 456"
          aria-invalid={error !== null}
          required
        />
      </Field.Field>
    </form>
  {/if}
  {#if error !== null}
    <Alert.Root variant="destructive" role="alert"><Alert.Description>{error}</Alert.Description></Alert.Root>
  {/if}
  <form
    method="POST"
    autocomplete="off"
    action={asOpened("?/start")}
    bind:this={startForm}
    use:enhance={starting}
    hidden={shown !== null}
  >
    <noscript><Button type="submit" variant="outline" class="h-12 w-full">Show my setup key</Button></noscript>
  </form>
  {#snippet actions()}
    {#if shown !== null}<Button type="submit" form="verify" class="h-12" disabled={busy}>Verify code</Button>{/if}
    <Button href={resolve("/setup/confirm")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
