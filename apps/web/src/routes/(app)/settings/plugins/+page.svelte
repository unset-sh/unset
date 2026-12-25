<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  // Settings › Plugins: what Core offers and the permissions each asks for, as plain forms. Adding one or granting
  // more first asks the member to confirm: on `stepUp` the page runs that step and sends the form once more.
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import ConfirmDialog from "#lib/components/confirm/confirm-dialog.svelte";
  import ConfirmWithoutScript from "#lib/components/confirm/confirm-without-script.svelte";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { focus, holdFocus } from "#lib/components/keep-focus.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  let confirmDialog = $state<ReturnType<typeof ConfirmDialog>>();
  /** Set by the confirm step when it did not finish; the server's own refusal otherwise. */
  let prompt = $state<string | null>(null);
  const pluginError = $derived(prompt ?? (form !== null && "pluginError" in form ? form.pluginError : null));
  /** The plain confirm forms' answer: after a refusal that asked for a confirmation, or one of their own posts. */
  const plainConfirm = $derived(
    form !== null &&
      (("stepUp" in form && form.stepUp === true) || "sent" in form || "checked" in form || "error" in form)
      ? {
          ...("sent" in form ? { sent: form.sent === true } : {}),
          ...("checked" in form ? { checked: form.checked === true } : {}),
          ...("error" in form && typeof form.error === "string" ? { error: form.error } : {}),
        }
      : null,
  );
  /** Installed, and the consent still holds: only its permissions are left to change. */
  const isAccepted = (plugin: PageProps["data"]["plugins"][number]) =>
    plugin.installation !== undefined &&
    !plugin.unfinished &&
    !plugin.installation.authorChanged &&
    !plugin.installation.askAgain;
  const unfinished = $derived(
    data.valuesStay
      ? "It is off, but it still has to be removed."
      : "It is off, but some of what it stored for you may be left.",
  );
  /** The plugin that stored something before, while its member is asked what happens to it, and what they had ticked. */
  const asking = $derived(form?.keptFor ?? null);
  /** The question is for one author's plugin: not for another's of that name, nor once it can't be added. */
  const isAsked = (plugin: PageProps["data"]["plugins"][number]) =>
    asking?.name === plugin.name && asking.author === plugin.author && !plugin.switchedOff;
  const isTicked = (plugin: PageProps["data"]["plugins"][number], operation: string) =>
    asking !== null && isAsked(plugin)
      ? asking.ticked.includes(operation)
      : (plugin.installation?.operations.includes(operation) ?? true);
  // A second `stepUp` in a row is shown as the refusal it is, never another prompt.
  let stepping = false;
  const saving: SubmitFunction = ({ formElement, submitter }) => {
    prompt = null;
    const restore = holdFocus(formElement);
    return async ({ result, update }) => {
      if (result.type !== "failure" || result.data?.["stepUp"] !== true || stepping) {
        stepping = false;
        // Not done, and this page may no longer show how it stands: a removal or a deletion may have begun.
        await update(result.type === "failure" && result.data?.["changed"] === true ? { refreshAll: true } : {});
        return restore();
      }
      stepping = true;
      const problem = (await confirmDialog?.ask()) ?? null;
      if (problem !== null) {
        prompt = problem;
        stepping = false;
        return;
      }
      formElement.requestSubmit(submitter instanceof HTMLButtonElement ? submitter : null);
    };
  };
</script>

{#snippet permissions(plugin: PageProps["data"]["plugins"][number])}
  <!-- One whose removal did not finish is added like a new one, from what the member allowed before. -->
  {@const held = plugin.unfinished ? undefined : plugin.installation}
  <form
    method="POST"
    autocomplete="off"
    action={asOpened("?/install")}
    use:enhance={saving}
    class="flex flex-col gap-3"
  >
    <input type="hidden" name="name" value={plugin.name} />
    <input type="hidden" name="author" value={plugin.author} />
    {#if plugin.unfinished}<input type="hidden" name="again" value="yes" />{/if}
    <Field.Set>
      <Field.Legend variant="label">It may</Field.Legend>
      {#if plugin.operations.length === 0}
        <p class="text-muted-foreground text-sm">Nothing of yours: it asks for no permission.</p>
      {/if}
      {#each plugin.operations as operation (operation.id)}
        <Field.Field orientation="horizontal">
          <NativeCheckbox
            id="{plugin.name}-{operation.id}"
            name="operation"
            value={operation.id}
            checked={isTicked(plugin, operation.id)}
          />
          <Field.Label for="{plugin.name}-{operation.id}">{operation.consent}</Field.Label>
        </Field.Field>
      {/each}
    </Field.Set>
    {#if isAsked(plugin)}
      <input type="hidden" name="adding" value="yes" />
      <p class="text-sm">
        {`${plugin.title} stored something for you before. It can have that back, or start with nothing.`}
      </p>
    {/if}
    <div class="flex flex-wrap gap-2">
      {#if isAsked(plugin)}
        <Button type="submit" name="kept" value="use">Add and give it back</Button>
        <Button type="submit" name="kept" value="delete" variant="destructive">Delete it, then add</Button>
      {:else}
        <Button
          type="submit"
          name="adding"
          disabled={plugin.switchedOff && !isAccepted(plugin)}
          value={isAccepted(plugin) ? "no" : "yes"}
          >{isAccepted(plugin) ? "Save permissions" : `Add ${plugin.title}`}</Button
        >
      {/if}
      {#if held}
        <Button type="submit" variant="destructive" formaction={asOpened("?/remove")}>Remove {plugin.title}</Button>
      {/if}
    </div>
  </form>
{/snippet}

<ConfirmDialog bind:this={confirmDialog} methods={data.confirm} />
<Card.Root class="w-full" role="region" aria-labelledby="plugins-title">
  <Card.Header>
    <Card.Title><h2 id="plugins-title">Available plugins</h2></Card.Title>
    <Card.Description>
      Plugins only reach what you grant them, and every plugin is reviewed before it's offered. A plugin can only do
      what you could do yourself, and you can change or remove it at any time.
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-6">
    {#if data.plugins.length === 0}
      <p class="text-muted-foreground text-sm">No plugins are offered yet.</p>
    {/if}
    {#each data.plugins as plugin (plugin.name)}
      <section aria-labelledby="plugin-{plugin.name}" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="plugin-{plugin.name}" class="font-medium">
            {plugin.title} <span class="text-muted-foreground text-sm">{plugin.version}</span>
            <span class="text-muted-foreground text-sm break-all">by {plugin.by}</span>
          </h3>
          {#if plugin.openable}
            <Button variant="outline" href={resolve("/(app)/plugins/[name]", { name: plugin.name })}>Open</Button>
          {/if}
        </div>
        <p class="text-sm">{plugin.description}</p>
        {#if plugin.switchedOff}
          <Alert.Root>
            <Alert.Description>
              {`${plugin.title} is switched off for everyone right now. It does nothing and can't be added.`}
              {#if isAccepted(plugin)}You can still take back what it may do, or remove it.{/if}
            </Alert.Description>
          </Alert.Root>
        {/if}
        {#if plugin.installation?.authorChanged}
          <Alert.Root>
            <Alert.Description>
              {`${plugin.title} comes from ${plugin.by}, which is not an author you agreed to. It is off until you check what it may do and add it again.`}
              {#if !data.valuesStay}Adding it deletes what was kept for you under its name.{/if}
            </Alert.Description>
          </Alert.Root>
        {:else if plugin.installation?.askAgain && !plugin.unfinished}
          <Alert.Root>
            <Alert.Description>
              {`${plugin.title} is off until you check what it may do and add it again. That happens when a plugin was not offered for a while, or after unset.sh was restored from a backup. What it stored for you is kept.`}
            </Alert.Description>
          </Alert.Root>
        {:else if plugin.notAllowed.length > 0 && !plugin.unfinished}
          <Alert.Root>
            <Alert.Description>
              {`${plugin.title} asks for ${plugin.notAllowed.length} ${plugin.notAllowed.length === 1 ? "permission" : "permissions"} you have not allowed.`}
              Tick what it may do and save.
            </Alert.Description>
          </Alert.Root>
        {/if}
        {#if plugin.unfinished}
          <Alert.Root>
            <Alert.Description>
              {`Removing ${plugin.title} has not finished. ${unfinished}`}
            </Alert.Description>
          </Alert.Root>
          <form method="POST" autocomplete="off" action={asOpened("?/remove")} use:enhance={saving}>
            <input type="hidden" name="name" value={plugin.name} />
            <Button type="submit" variant="destructive">Try removing {plugin.title} again</Button>
          </form>
          {#if !plugin.switchedOff}
            <details open={isAsked(plugin)} class="rounded-md border p-4">
              <summary class="cursor-pointer text-sm font-medium">Add {plugin.title} again instead</summary>
              <p class="text-muted-foreground my-2 text-sm">
                {data.valuesStay
                  ? "What unset kept for it is deleted first."
                  : "What it stored for you is deleted first, so it starts anew."}
              </p>
              {@render permissions(plugin)}
            </details>
          {/if}
        {:else}
          {@render permissions(plugin)}
        {/if}
      </section>
    {/each}
    {#each data.withdrawn as plugin (plugin.name)}
      <section aria-labelledby="plugin-{plugin.name}" class="flex flex-col gap-3">
        <h3 id="plugin-{plugin.name}" class="font-medium">
          {plugin.name}
          {#if plugin.author}<span class="text-muted-foreground text-sm break-all">by {plugin.author}</span>{/if}
        </h3>
        <p class="text-sm">
          {#if !plugin.enabled}
            {`Removing this plugin has not finished. ${unfinished}`}
          {:else}
            This plugin isn't offered right now, so it does nothing.
            {data.valuesStay
              ? "What it stored for you stays until you delete it."
              : "Removing it deletes what it stored for you."}
          {/if}
        </p>
        <form method="POST" autocomplete="off" action={asOpened("?/remove")} use:enhance={saving}>
          <input type="hidden" name="name" value={plugin.name} />
          <Button type="submit" variant="destructive"
            >{plugin.enabled ? `Remove ${plugin.name}` : `Try removing ${plugin.name} again`}</Button
          >
        </form>
      </section>
    {/each}
    {#if data.stored === null}
      <p class="text-sm">What plugins stored in your own account can't be read right now. Try again later.</p>
    {:else if data.stored.length > 0 || data.moreStored || data.storedAfter !== null}
      <section aria-labelledby="stored-title" class="flex flex-col gap-3">
        <h3 id="stored-title" class="font-medium">Stored by plugins</h3>
        <p class="text-sm">
          This is kept with your account provider and stays when you remove a plugin. It is part of your data export.
        </p>
        {#if data.moreStored}
          <p class="text-sm">
            There is more in your account than this part of the list and your data export can show. Your account
            provider has all of it.
          </p>
        {/if}
        {#if data.stored.length === 0}<p class="text-sm">Nothing is stored in this part.</p>{/if}
        {#each data.stored as stored (stored.key)}
          <form
            method="POST"
            autocomplete="off"
            action={asOpened(
              data.storedAfter === null
                ? "?/deleteStored"
                : `?/deleteStored&after=${encodeURIComponent(data.storedAfter)}`,
            )}
            use:enhance={saving}
            class="flex flex-wrap items-center justify-between gap-2"
          >
            <input type="hidden" name="key" value={stored.key} />
            <span class="text-sm break-all">
              {#if stored.name === undefined}
                Unknown ({stored.key})
              {:else}
                {stored.name} <span class="text-muted-foreground">by {stored.author}</span>
              {/if}
              {#if stored.deleting}<span class="text-muted-foreground">Not all of it is deleted yet.</span>{/if}
            </span>
            <Button type="submit" variant="destructive"
              >Delete what {stored.name ?? "it"} stored{stored.deleting ? ", again" : ""}</Button
            >
          </form>
        {/each}
        {#if data.nextStored !== null}
          <Button variant="outline" class="self-start" href="?after={encodeURIComponent(data.nextStored)}"
            >Show the next part</Button
          >
        {/if}
      </section>
    {/if}
    {#if plainConfirm !== null}
      <ConfirmWithoutScript methods={data.confirm} answer={plainConfirm} then="Then repeat the action you chose." />
    {/if}
    {#if pluginError !== null}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
        ><Alert.Description>{pluginError}</Alert.Description></Alert.Root
      >{/if}
    <p role="status">{form && "done" in form ? form.done : ""}</p>
  </Card.Content>
</Card.Root>
