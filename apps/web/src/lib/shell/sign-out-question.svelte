<!--
  Signing out with unsaved changes asks first, whichever Sign out was pressed (any form posting to /logout). For this
  page's own changes: save and sign out, sign out anyway, or keep editing (D006). For another tab's: signing out closes
  the account there too, so it says so and offers to stay.
-->
<script lang="ts">
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import { unsavedElsewhere } from "./every-tab.ts";
  import { pendingSave, signOut } from "./unsaved.ts";

  let open = $state(false);
  let here = $state(false);
  let elsewhere = $state(false);
  let saving = $state(false);
  let asking = false;
  let form: HTMLFormElement | undefined;
  const focus = focusReturn();

  async function signingOut(event: SubmitEvent) {
    const sent = event.target;
    if (signOut.leaving || !(sent instanceof HTMLFormElement)) return;
    if (new URL(sent.action).pathname !== "/logout") return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    form = sent;
    // The account menu closes as the question opens, so focus comes back to the button that opened it.
    const menu = sent.closest<HTMLElement>("[popover]")?.id;
    focus.from(menu === undefined ? null : document.querySelector<HTMLElement>(`[popovertarget="${menu}"]`));
    elsewhere = await unsavedElsewhere();
    here = pendingSave() !== null;
    asking = false;
    if (here || elsewhere) open = true;
    else leave();
  }
  function leave() {
    open = false;
    signOut.leaving = true;
    form?.requestSubmit();
  }
  async function saveThenLeave() {
    saving = true;
    const saved = (await pendingSave()?.()) ?? true;
    saving = false;
    // A save that did not go through keeps the member signed in, with the page showing why and their edits.
    if (saved) leave();
    else open = false;
  }
</script>

<svelte:document onsubmitcapture={signingOut} />

<AlertDialog.Root bind:open>
  <AlertDialog.Content onCloseAutoFocus={focus.restore}>
    <AlertDialog.Header>
      <AlertDialog.Title>{here ? "Save your changes before signing out?" : "Sign out in every tab?"}</AlertDialog.Title>
      <AlertDialog.Description>
        {#if here}
          This page has changes that are not saved yet.
          {#if elsewhere}Another tab has some too: save them there first, or they will be lost.{/if}
        {:else}
          Another tab has changes that are not saved yet. Signing out closes your account in every tab of this browser,
          and those changes will be lost.
        {/if}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      {#if here}
        <AlertDialog.Cancel disabled={saving}>Keep editing</AlertDialog.Cancel>
        <Button variant="outline" disabled={saving} onclick={leave}>Sign out without saving</Button>
        <Button disabled={saving} onclick={saveThenLeave}>{saving ? "Saving…" : "Save and sign out"}</Button>
      {:else}
        <AlertDialog.Cancel>Stay signed in</AlertDialog.Cancel>
        <Button variant="destructive" onclick={leave}>Sign out anyway</Button>
      {/if}
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
