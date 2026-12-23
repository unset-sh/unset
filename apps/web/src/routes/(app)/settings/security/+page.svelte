<script lang="ts">
  import SignOutNote from "#lib/shell/sign-out-note.svelte";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  // Settings › Security: passkeys, security keys and signed-in browsers. Adding a passkey needs script (the browser's
  // WebAuthn JSON methods); renaming and removing are plain forms. On `stepUp` the page runs the confirmation and
  // sends the same form once more; a rename asks for a passkey only.
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { focus } from "#lib/components/keep-focus.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import ConfirmMethods from "#lib/components/confirm/confirm-methods.svelte";
  import { type Accepts, acceptsOf } from "#lib/passkey/confirm.ts";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import { removalTarget } from "#lib/passkey/removal.ts";
  import { scopeSentence } from "#lib/agents/request.ts";
  import { enhance } from "$app/forms";
  import { onMount, tick } from "svelte";
  import { page } from "$app/state";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import type { ActionResult, SubmitFunction } from "$app/forms";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  let confirmDialog = $state<ReturnType<typeof ConfirmDialog>>();
  const ask = async (accepts: Accepts = "any") => (await confirmDialog?.ask(accepts)) ?? null;

  /** Whether this browser can add one: script runs, and it has WebAuthn's JSON methods. */
  let supported = $state(false);
  onMount(() => {
    supported = typeof PublicKeyCredential === "function" && "parseCreationOptionsFromJSON" in PublicKeyCredential;
  });

  /** Set by the browser's own WebAuthn prompt: a cancel or a refusal there never reaches the server. */
  let prompt = $state<string | null>(null);
  const error = $derived(prompt ?? form?.error ?? null);

  let answer = $state<HTMLInputElement>();
  let addForm = $state<HTMLFormElement>();
  let startForm = $state<HTMLFormElement>();
  let busy = $state(false);
  // The Add button is disabled while a passkey is being added, which drops its focus; it takes it back at the end.
  let addButton = $state<HTMLElement | null>(null);
  let wasBusy = false;
  $effect(() => {
    if (busy) wasBusy = true;
    else if (wasBusy) {
      wasBusy = false;
      void tick().then(() => {
        if (document.activeElement === null || document.activeElement === document.body) addButton?.focus();
      });
    }
  });

  /**
   * A refusal that asks for the passkey step: run it, then send `form` again, once. True when it handled `result`;
   * a second `stepUp` in a row is shown as the refusal it is.
   */
  let stepping = false;
  /** While the passkey step runs, the remove dialog steps aside, so its overlay never covers the step's own dialog. */
  let confirming = $state(false);
  async function steppedUp(
    result: ActionResult,
    form: HTMLFormElement | undefined,
    show: (problem: string) => void = (problem) => (prompt = problem),
    passkeyOnly = false,
  ): Promise<boolean> {
    if (result.type !== "failure" || result.data?.["stepUp"] !== true || stepping || form === undefined) {
      stepping = false;
      return false;
    }
    stepping = true;
    confirming = true;
    const problem = await ask(passkeyOnly ? "passkey" : acceptsOf(result.data));
    confirming = false;
    busy = false;
    if (problem !== null) {
      show(problem);
      stepping = false;
      return true;
    }
    form.requestSubmit();
    return true;
  }

  /**
   * The start's options go to the browser's passkey prompt; its answer is posted to `?/add`, bound by the cookie the
   * start set. With no answer (the member cancelled, or the authenticator refused) nothing is posted.
   */
  const starting: SubmitFunction = () => {
    prompt = null;
    busy = true;
    return async ({ result, update }) => {
      if (await steppedUp(result, startForm)) return;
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
        // InvalidStateError: the authenticator already holds one of this account's passkeys (excludeCredentials).
        prompt =
          cause instanceof DOMException && cause.name === "InvalidStateError"
            ? "This device already has a passkey for your account. To add another, use a different device."
            : "No passkey was added. Try again when you're ready, or use another passkey or security key.";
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

  // A passkey's name changes only after one of the member's passkeys is used (a code does not count), as backend checks.
  const renamed: SubmitFunction = ({ formElement }) => {
    prompt = null;
    return async ({ result, update }) => {
      if (await steppedUp(result, formElement, undefined, true)) return;
      await update({ reset: false });
    };
  };

  // Remove stays a submit button of its rename form, so it works without script; with script its click opens a dialog
  // that posts `?/remove` for the one passkey it was opened for (`id`).
  let removing = $state<{ id: string; name: string; chat?: true } | null>(null);
  const removeFocus = focusReturn();
  let sending = $state(false);
  let removeForm = $state<HTMLFormElement>();
  let removeChatForm = $state<HTMLFormElement>();
  const closeRemove = () => {
    removing = null;
    sending = false;
  };
  function removal(form: () => HTMLFormElement | undefined, show: (problem: string | null) => void): SubmitFunction {
    const target = removalTarget();
    return ({ formData, cancel }) => {
      const id = target(stepping, removing?.id ?? null);
      if (id === null) return cancel();
      formData.set("id", id);
      sending = true;
      show(null);
      return async ({ result, update }) => {
        const handled = await steppedUp(result, form(), show);
        // `stepping` stays set while the same form goes again after the passkey step.
        if (handled && stepping) return;
        closeRemove();
        if (!handled) await update();
      };
    };
  }
  const removed = removal(
    () => removeForm,
    (problem) => (prompt = problem),
  );
  // A chat passkey asks the same way; its form, its step-up problem and its errors are the chat card's own.
  let chatPrompt = $state<string | null>(null);
  const chatError = $derived(chatPrompt ?? form?.chatError ?? null);
  const removedChat = removal(
    () => removeChatForm,
    (problem) => (chatPrompt = problem),
  );

  const site = $derived(page.url.host);
  const chatSite = $derived(data.shell.chat === null ? null : new URL(data.shell.chat).host);
  const day = (iso: string) => new Date(iso).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
  /** What a passkey is called when it has no name: the day it was added tells two of them apart. */
  const called = (passkey: { name?: string | null; provider?: string | null; createdAt: string }) =>
    passkey.name ?? passkey.provider ?? `passkey added ${day(passkey.createdAt)}`;
  // Chat passkeys carry no name, and several are often added the same day, as are signed-in browsers: the time tells them apart.
  const moment = (iso: string) =>
    `${new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
  const row = "flex flex-col gap-3 py-4 first:pt-0 last:pb-0";
  const deviceRow = "flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between";
  let devicesPrompt = $state<string | null>(null);
  const devicesError = $derived(devicesPrompt ?? form?.devicesError ?? data.devicesError);
  let endOthersForm = $state<HTMLFormElement>();
  let endingOthers = $state(false);
  let endOthersOpen = $state(false);
  const endOthersFocus = focusReturn();
  const endedOthers: SubmitFunction = () => {
    devicesPrompt = null;
    endingOthers = true;
    return async ({ result, update }) => {
      endOthersOpen = false;
      endingOthers = false;
      if (await steppedUp(result, endOthersForm, (problem) => (devicesPrompt = problem))) return;
      await update();
      await endOthersFocus.settle();
    };
  };
  const allowed = (scopes: readonly string[]) => scopes.map(scopeSentence).join(" ");
  const deviceSignInAgain = $derived(form?.deviceSignInAgain ?? data.deviceSignInAgain);
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/security")}</title></svelte:head>

<ConfirmDialog bind:this={confirmDialog} methods={data.confirm} />
<Card.Root class="w-full" role="region" aria-labelledby="passkeys-title">
  <Card.Header>
    <Card.Title><h2 id="passkeys-title">Account passkeys and security keys</h2></Card.Title>
    <Card.Description>
      A passkey lets you confirm it's you with your fingerprint, face or device PIN. It can live in your phone, your
      computer or a password manager. A security key is a small device you plug in or tap. Both work only on unset, and
      we keep no secret from them, only a public key.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.passkeys !== null}
      {#if data.passkeys.length === 0}
        <p class="m-0 text-sm text-muted-foreground">You have no passkeys yet.</p>
      {:else}
        <ul class="m-0 list-none divide-y p-0">
          {#each data.passkeys as passkey (passkey.id)}
            <li class={row}>
              <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span class="font-medium">{passkey.name ?? passkey.provider ?? "Passkey"}</span>
                <span class="text-sm text-muted-foreground">
                  For {site} · {passkey.synced ? "Synced between your devices" : "On one device or key"} · Added
                  <time datetime={passkey.createdAt}>{day(passkey.createdAt)}</time>
                </span>
              </div>
              <form
                method="POST"
                autocomplete="off"
                action={asOpened("?/rename")}
                class="flex flex-col gap-2 sm:flex-row sm:items-end"
                use:enhance={renamed}
              >
                <input type="hidden" name="id" value={passkey.id} />
                <Field.Field class="sm:flex-1">
                  <Field.Label for={`name-${passkey.id}`}>Name</Field.Label>
                  <Input
                    id={`name-${passkey.id}`}
                    name="name"
                    aria-label="Name of {called(passkey)}"
                    maxlength={64}
                    required
                    value={passkey.name ?? passkey.provider ?? ""}
                  />
                </Field.Field>
                <div class="flex gap-2">
                  <IconButton
                    type="submit"
                    variant="outline"
                    size="icon"
                    icon="edit"
                    label="Rename {called(passkey)}"
                  />
                  <IconButton
                    type="submit"
                    variant="outline"
                    size="icon"
                    icon="delete"
                    label="Remove {called(passkey)}"
                    formaction={asOpened("?/remove")}
                    formnovalidate
                    disabled={sending}
                    onclick={(event: MouseEvent) => {
                      event.preventDefault();
                      removeFocus.from(event.currentTarget as HTMLElement);
                      removing = { id: passkey.id, name: called(passkey) };
                    }}
                  />
                </div>
              </form>
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <LoadProblem title="Your passkeys couldn't be loaded" />
    {/if}
    {#if error !== null}<Alert.Root
        variant="destructive"
        class="mt-4"
        tabindex={-1}
        {@attach (prompt ?? form?.error) ? focus : undefined}><Alert.Description>{error}</Alert.Description></Alert.Root
      >{/if}
    {#if form?.signInAgain}
      <form method="POST" autocomplete="off" action={asOpened("/logout")} class="mt-2">
        <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out to sign in again</Button>
        <SignOutNote />
      </form>
    {/if}
    <!-- Always on the page, so a change of its text is read out; a region inserted already filled often is not. -->
    <p role="status" class="mt-4 empty:mt-0">
      {form?.added ? "Passkey added." : form?.renamed ? "Renamed." : form?.removed ? "Passkey removed." : ""}
    </p>
    {#if form?.options && !supported}
      <Alert.Root class="mt-4"
        ><Alert.Description>Adding a passkey needs JavaScript and a browser that supports passkeys.</Alert.Description
        ></Alert.Root
      >
    {/if}
  </Card.Content>
  <Card.Footer class="flex flex-col items-start gap-2">
    <form method="POST" autocomplete="off" action={asOpened("?/start")} use:enhance={starting} bind:this={startForm}>
      <Button bind:ref={addButton} type="submit" disabled={busy}
        ><Icon name="add" size={16} />Add a passkey or security key</Button
      >
    </form>
    <form
      method="POST"
      autocomplete="off"
      action={asOpened("?/remove")}
      hidden
      bind:this={removeForm}
      use:enhance={removed}
    ></form>
    <form method="POST" autocomplete="off" action={asOpened("?/add")} hidden bind:this={addForm} use:enhance={finished}>
      <input type="hidden" name="response" bind:this={answer} />
    </form>
    <noscript><p class="m-0 text-sm text-muted-foreground">Adding a passkey needs JavaScript.</p></noscript>
    <p class="m-0 text-sm text-muted-foreground">
      Your password manager may list a passkey for {site} that isn't here, such as one from an account you deleted. It no
      longer works, and you can delete it there.
    </p>
  </Card.Footer>
</Card.Root>

<ConfirmMethods methods={data.confirm} {ask} />

{#if data.shell.chat !== null}
  <Card.Root class="w-full" role="region" aria-labelledby="chat-passkeys-title">
    <Card.Header>
      <Card.Title><h2 id="chat-passkeys-title">Messages passkeys</h2></Card.Title>
      <Card.Description>
        A Messages passkey opens your messages{chatSite === null ? "" : ` on ${chatSite}`} with your fingerprint, face or
        device PIN. Messages live on their own site, so they need their own passkeys, apart from the ones above; your password
        manager lists them under that site. Your recovery key is the backup.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      {#if data.chatPasskeys !== null}
        {#if data.chatPasskeys.length === 0}
          <p class="m-0 text-sm text-muted-foreground">You have no Messages passkeys.</p>
        {:else}
          <ul class="m-0 list-none divide-y p-0">
            {#each data.chatPasskeys as passkey (passkey.id)}
              <li class={deviceRow}>
                <div class="flex flex-col gap-1">
                  <span class="font-medium">Messages passkey</span>
                  <span class="text-sm text-muted-foreground">
                    {#if chatSite !== null}For {chatSite} ·{/if} Added
                    <time datetime={passkey.createdAt}>{moment(passkey.createdAt)}</time>
                  </span>
                  <span class="text-sm text-muted-foreground">
                    {#if passkey.lastUsedAt === null}Never used{:else}Last used <time datetime={passkey.lastUsedAt}
                        >{moment(passkey.lastUsedAt)}</time
                      >{/if}
                  </span>
                  {#if !passkey.unlocks}
                    <span class="inline-flex items-center gap-1.5 text-sm">
                      <Icon name="warning" size={16} />Can't unlock messages on this device; use your recovery key.
                    </span>
                  {/if}
                </div>
                <form method="POST" autocomplete="off" action={asOpened("?/removeChat")}>
                  <input type="hidden" name="id" value={passkey.id} />
                  <IconButton
                    type="submit"
                    variant="outline"
                    size="icon"
                    icon="delete"
                    label="Remove the Messages passkey added {moment(passkey.createdAt)}"
                    disabled={sending}
                    onclick={(event: MouseEvent) => {
                      event.preventDefault();
                      removeFocus.from(event.currentTarget as HTMLElement);
                      removing = {
                        id: passkey.id,
                        name: `the Messages passkey added ${moment(passkey.createdAt)}`,
                        chat: true,
                      };
                    }}
                  />
                </form>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <LoadProblem title="Your Messages passkeys couldn't be loaded" />
      {/if}
      {#if chatError !== null}<Alert.Root
          variant="destructive"
          class="mt-4"
          tabindex={-1}
          {@attach (chatPrompt ?? form?.chatError) ? focus : undefined}
          ><Alert.Description>{chatError}</Alert.Description></Alert.Root
        >{/if}
      <p role="status" class="mt-4 empty:mt-0">{form?.chatRemoved ? "Messages passkey removed." : ""}</p>
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("?/removeChat")}
        hidden
        bind:this={removeChatForm}
        use:enhance={removedChat}
      ></form>
    </Card.Content>
  </Card.Root>

  <Card.Root class="w-full" role="region" aria-labelledby="recovery-title">
    <Card.Header>
      <Card.Title><h2 id="recovery-title">Messages recovery</h2></Card.Title>
      <Card.Description
        >Your recovery key opens your messages if you lose your devices and Messages passkeys. Keep it written down or
        in a password manager.</Card.Description
      >
    </Card.Header>
    <Card.Content class="flex flex-col gap-6">
      <div class="flex flex-col items-start gap-3">
        <p class="text-sm text-muted-foreground">
          After a new key, your old key and every Messages passkey stop unlocking Messages, so you add Messages passkeys
          again. Your old key still opens the messages it locked.
        </p>
        <Button variant="outline" href="{data.shell.chat}/setup?step=new-key&return=/settings/security">
          <Icon name="tabler:key" size={16} />Get a new recovery key
        </Button>
      </div>
      <div class="flex flex-col items-start gap-3">
        <p class="text-sm text-muted-foreground">
          Use a previous recovery key to open the older messages it protected.
        </p>
        <Button variant="outline" href="{data.shell.chat}/setup?step=old-key&return=/settings/security">
          <Icon name="tabler:key" size={16} />Unlock older messages
        </Button>
      </div>
    </Card.Content>
  </Card.Root>
{/if}

<Card.Root class="w-full" role="region" aria-labelledby="devices-title">
  <Card.Header>
    <Card.Title><h2 id="devices-title">Signed-in browsers</h2></Card.Title>
    <Card.Description>
      If you don't recognise one, or no longer use it, sign it out. To sign out this browser, use Sign out.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.devices !== null}
      <ul class="m-0 list-none divide-y p-0">
        {#each data.devices as device (device.id)}
          <li class={deviceRow}>
            <div class="flex items-start gap-3">
              <Icon name="devices" size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
              <div class="flex flex-col gap-1">
                <span class="flex flex-wrap items-baseline gap-x-2">
                  <span class="font-medium">{device.label}</span>
                  {#if device.current}<span class="text-sm text-muted-foreground">This browser</span>{/if}
                </span>
                <span class="text-sm text-muted-foreground">
                  Signed in <time datetime={device.createdAt}>{moment(device.createdAt)}</time> · Last active
                  <time datetime={device.lastActiveAt}>{moment(device.lastActiveAt)}</time>
                </span>
                {#if device.address !== null}
                  <span class="text-sm text-muted-foreground">From <span class="font-mono">{device.address}</span></span
                  >
                {/if}
                {#if device.current}<SignOutNote />{/if}
              </div>
            </div>
            {#if device.current}
              <form method="POST" autocomplete="off" action={asOpened("/logout")}>
                <IconButton type="submit" variant="outline" size="icon" icon="signout" label="Sign out this browser" />
              </form>
            {:else}
              <form method="POST" autocomplete="off" action={asOpened("?/end")}>
                <input type="hidden" name="id" value={device.id} />
                <IconButton
                  type="submit"
                  variant="outline"
                  size="icon"
                  icon="signout"
                  label="Sign out {device.label}, last active {moment(device.lastActiveAt)}"
                />
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    {:else if !deviceSignInAgain}
      <LoadProblem title="Your signed-in browsers couldn't be loaded" />
    {/if}
    {#if devicesError !== null}<Alert.Root
        variant="destructive"
        class="mt-4"
        tabindex={-1}
        {@attach form?.devicesError ? focus : undefined}
        ><Alert.Description>{devicesError}</Alert.Description></Alert.Root
      >{/if}
    {#if deviceSignInAgain}
      <form method="POST" autocomplete="off" action={asOpened("/logout")} class="mt-2">
        <Button type="submit" variant="outline"><Icon name="signout" size={16} />Sign out to sign in again</Button>
        <SignOutNote />
      </form>
    {/if}
    <p role="status" class="mt-4 empty:mt-0">
      {form?.ended
        ? "That browser is signed out."
        : form?.endedOthers
          ? "Every other browser is signed out, and your agents are disconnected."
          : ""}
    </p>
  </Card.Content>
  {#if data.devices !== null && data.devices.some((device) => !device.current)}
    <Card.Footer>
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("?/endOthers")}
        bind:this={endOthersForm}
        use:enhance={endedOthers}
      >
        <Button
          type="submit"
          variant="outline"
          disabled={endingOthers}
          onclick={(event: MouseEvent) => {
            event.preventDefault();
            endOthersFocus.from(event.currentTarget as HTMLElement);
            endOthersOpen = true;
          }}><Icon name="signout" size={16} />Sign out everywhere else</Button
        >
      </form>
    </Card.Footer>
  {/if}
</Card.Root>

<AlertDialog.Root
  open={endOthersOpen && !confirming}
  onOpenChange={(open) => !open && !endingOthers && (endOthersOpen = false)}
>
  <AlertDialog.Content onCloseAutoFocus={endOthersFocus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>Sign out everywhere else?</AlertDialog.Title>
      <AlertDialog.Description>
        Every other browser is signed out, and for now every agent you connected is disconnected too. This browser stays
        signed in. You may be asked to confirm it's you first.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={endingOthers}>Cancel</AlertDialog.Cancel>
      <AlertDialog.Action variant="destructive" disabled={endingOthers} onclick={() => endOthersForm?.requestSubmit()}
        >Sign out everywhere else</AlertDialog.Action
      >
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<Card.Root class="w-full" role="region" aria-labelledby="agents-title">
  <Card.Header>
    <Card.Title><h2 id="agents-title">Connected apps</h2></Card.Title>
    <Card.Description>
      Apps and AI agents you allowed to act for you. Signing out doesn't disconnect them. Disconnect one and it loses
      access at once.
    </Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.agents === null}
      <LoadProblem title="Your connected apps couldn't be loaded" />
    {:else if data.agents.length === 0}
      <p class="text-sm text-muted-foreground">No apps are connected.</p>
    {:else}
      <ul class="m-0 list-none divide-y p-0">
        {#each data.agents as agent (agent.clientId)}
          {@const name = agent.name ?? "Unnamed app"}
          <li class={deviceRow}>
            <div class="flex items-start gap-3">
              <Icon name="apps" size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
              <div class="flex flex-col gap-1">
                <span class="font-medium">{name}</span>
                {#if agent.connectedAt || agent.lastUsedAt}
                  <span class="text-sm text-muted-foreground">
                    {#if agent.connectedAt}
                      Connected <time datetime={agent.connectedAt}>{moment(agent.connectedAt)}</time>
                    {/if}
                    {#if agent.connectedAt && agent.lastUsedAt}·{/if}
                    {#if agent.lastUsedAt}
                      Last used <time datetime={agent.lastUsedAt}>{moment(agent.lastUsedAt)}</time>
                    {/if}
                  </span>
                {/if}
                <span class="text-sm text-muted-foreground">{allowed(agent.scopes)}</span>
              </div>
            </div>
            <form method="POST" autocomplete="off" action={asOpened("?/disconnect")}>
              <input type="hidden" name="clientId" value={agent.clientId} />
              <Button type="submit" variant="outline"><Icon name="remove" size={16} />Disconnect {name}</Button>
            </form>
          </li>
        {/each}
      </ul>
    {/if}
    {#if form?.agentsError}<Alert.Root variant="destructive" class="mt-4" tabindex={-1} {@attach focus}
        ><Alert.Description>{form.agentsError}</Alert.Description></Alert.Root
      >{/if}
    <p role="status" class="mt-4 empty:mt-0">{form?.disconnected ? "That app is disconnected." : ""}</p>
  </Card.Content>
</Card.Root>

{#if data.shell.chat !== null}
  <Card.Root class="w-full" role="region" aria-labelledby="message-history-title">
    <Card.Header>
      <Card.Title><h2 id="message-history-title">Delete message history</h2></Card.Title>
      <Card.Description>
        Permanently delete the old messages kept for old recovery keys, and every photo and file you sent. You can
        review what will be removed before confirming.
      </Card.Description>
    </Card.Header>
    <Card.Footer>
      <Button variant="outline" href="/settings/security/message-history">
        <Icon name="delete" size={16} />Review message history deletion
      </Button>
    </Card.Footer>
  </Card.Root>
{/if}

<AlertDialog.Root
  open={removing !== null && !confirming}
  onOpenChange={(open) => !open && !sending && (removing = null)}
>
  <AlertDialog.Content onCloseAutoFocus={removeFocus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>Remove {removing?.name ?? "this passkey"}?</AlertDialog.Title>
      <AlertDialog.Description>
        {removing?.chat
          ? "It will no longer unlock your messages. Your other Messages passkeys and your recovery key still will."
          : data.passkeys?.length === 1
            ? "It's your only passkey. You'll need to add one again before you can open your messages on a new browser."
            : "You will no longer be able to use it to confirm it's you on unset. You can add it again later."}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={sending}>Keep it</AlertDialog.Cancel>
      <AlertDialog.Action
        variant="destructive"
        disabled={sending}
        onclick={() => (removing?.chat ? removeChatForm : removeForm)?.requestSubmit()}>Remove</AlertDialog.Action
      >
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
