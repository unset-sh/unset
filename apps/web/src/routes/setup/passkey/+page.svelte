<script lang="ts">
  // Setup › Confirmations: add an unset passkey, used to confirm sensitive actions. The browser's own prompt runs it
  // (the same steps as Settings › Security); cancelling there keeps the member on this page with a note and focus on
  // it. "Use another method" offers an authenticator app or an email code instead (/setup/confirm).
  import { asOpened } from "#lib/shell/opened-for.ts";
  import SignInAgain from "#lib/components/sign-in-again/sign-in-again.svelte";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import type { SubmitFunction } from "$app/forms";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  let supported = $state(false);
  onMount(() => {
    supported = typeof PublicKeyCredential === "function" && "parseCreationOptionsFromJSON" in PublicKeyCredential;
  });

  /** Set by the browser's prompt: a cancel or a refusal there never reaches the server. */
  let prompt = $state<string | null>(null);
  const error = $derived(prompt ?? form?.error ?? data.error);
  let answer = $state<HTMLInputElement>();
  let addForm = $state<HTMLFormElement>();
  let busy = $state(false);
  const focus: Attachment<HTMLElement> = (node) => node.focus();

  const starting: SubmitFunction = () => {
    prompt = null;
    busy = true;
    return async ({ result, update }) => {
      const options: unknown = result.type === "success" ? result.data?.["options"] : undefined;
      if (options === undefined) {
        busy = false;
        return update();
      }
      try {
        const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
          options as PublicKeyCredentialCreationOptionsJSON,
        );
        const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
        if (credential === null || answer === undefined) throw new Error("no credential");
        answer.value = JSON.stringify(credential.toJSON());
        addForm?.requestSubmit();
      } catch (cause) {
        // NotAllowedError: the member closed the prompt or it timed out; anything else is the browser refusing.
        prompt =
          cause instanceof DOMException && cause.name === "NotAllowedError"
            ? "No passkey was added. Try again or choose another method."
            : "This browser couldn't add a passkey here. Try another browser or device.";
        busy = false;
      }
    };
  };
  const finished: SubmitFunction =
    () =>
    async ({ update }) => {
      busy = false;
      await update();
    };
</script>

<SetupPage
  eyebrow="Confirmations"
  step="confirmations"
  title="Make confirmations easier"
  description="Use a passkey to confirm sensitive actions on unset. Your device checks it's you with your face, fingerprint or screen lock."
>
  {#if data.added}
    <p role="status" class="m-0">
      {form?.added ? "Passkey added." : "You already have a way to confirm."} You can manage it in Settings › Security.
    </p>
  {:else}
    <p class="m-0 text-sm text-muted-foreground">You can manage your confirmation methods in Security settings.</p>
    {#if !supported}
      <Alert.Root
        ><Alert.Description>Adding a passkey needs a browser that supports passkeys.</Alert.Description></Alert.Root
      >
    {/if}
  {/if}
  {#if error !== null}
    <Alert.Root variant="destructive" role="alert" tabindex={-1} {@attach focus}>
      <Alert.Description>{error}</Alert.Description>
    </Alert.Root>
  {/if}
  {#if form?.signInAgain}<SignInAgain />{/if}
  <form method="POST" autocomplete="off" action={asOpened("?/add")} bind:this={addForm} use:enhance={finished} hidden>
    <input type="hidden" name="response" bind:this={answer} />
  </form>
  {#snippet actions()}
    {#if data.added}
      <Button href={data.next} class="h-12">Continue</Button>
    {:else}
      <form method="POST" autocomplete="off" action={asOpened("?/start")} use:enhance={starting} class="grid">
        <Button type="submit" class="h-12" disabled={!supported || busy}>Add an unset passkey</Button>
      </form>
    {/if}
    {#if !data.added}
      <Button href={resolve("/setup/confirm")} variant="ghost" class="h-12">Use another method</Button>
      <Button href={data.skip} variant="outline" class="h-12">Skip for now</Button>
    {/if}
    <Button href={resolve("/setup/privacy")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
