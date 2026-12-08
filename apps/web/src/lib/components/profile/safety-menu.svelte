<!--
  A visitor's "More" menu on someone's page: mute or unmute, block (after a confirmation) or unblock, and report to
  unset's moderators. Each posts a form to the page, which shows the new state. Blocks and mutes are private: the other
  member is not told. Bits UI owns the menu's and dialogs' keyboard, focus and ARIA; focus returns to More after each.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as DropdownMenu from "@unset-sh/ui/components/ui/dropdown-menu/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as RadioGroup from "@unset-sh/ui/components/ui/radio-group/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import ConfirmAction from "#lib/components/confirm/confirm-action.svelte";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import { keepFocus } from "#lib/components/keep-focus.ts";
  import { REPORT_REASONS } from "#lib/profile/report.ts";

  let {
    did,
    name,
    blocked,
    muted,
    reportError,
  }: { did: string; name: string; blocked: boolean; muted: boolean; reportError?: string | undefined } = $props();

  let muteForm = $state<HTMLFormElement>();
  let unblockForm = $state<HTMLFormElement>();
  let blocking = $state<ConfirmAction>();
  let moreButton = $state<HTMLElement | null>(null);
  let reporting = $state(false);
  const reportFocus = focusReturn();
  let sending = $state(false);
</script>

<form method="POST" action="?/mute" hidden bind:this={muteForm} use:enhance={keepFocus}>
  <input type="hidden" name="did" value={did} />
  <input type="hidden" name="on" value={muted ? "0" : "1"} />
</form>
<form method="POST" action="?/block" hidden bind:this={unblockForm} use:enhance={keepFocus}>
  <input type="hidden" name="did" value={did} />
  <input type="hidden" name="on" value="0" />
</form>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <IconButton {...props} bind:ref={moreButton} type="button" variant="ghost" icon="more" label="More for {name}" />
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content class="w-56" align="end" collisionPadding={8}>
    {#if !blocked}
      <DropdownMenu.Item class="pointer-coarse:min-h-11" onSelect={() => muteForm?.requestSubmit()}>
        <Icon name={muted ? "tabler:volume" : "tabler:volume-off"} size={16} />{muted ? "Unmute" : "Mute"}
      </DropdownMenu.Item>
    {/if}
    <DropdownMenu.Item
      class="pointer-coarse:min-h-11"
      onSelect={() => (blocked ? unblockForm?.requestSubmit() : blocking?.openFrom(moreButton))}
    >
      <Icon name="tabler:user-x" size={16} />{blocked ? "Unblock" : "Block"}
    </DropdownMenu.Item>
    <DropdownMenu.Separator />
    <DropdownMenu.Item
      variant="destructive"
      class="pointer-coarse:min-h-11"
      onSelect={() => (reportFocus.from(moreButton), (reporting = true))}
    >
      <Icon name="warning" size={16} />Report
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<ConfirmAction
  bind:this={blocking}
  key="block"
  action="?/block"
  title="Block {name}?"
  description="You stop following each other and stop being friends, and they can't send you requests or see your pages for followers, friends or close friends. You won't see them on unset. They aren't told. Your public page stays public."
  confirmLabel="Block"
>
  {#snippet fields()}
    <input type="hidden" name="did" value={did} />
    <input type="hidden" name="on" value="1" />
  {/snippet}
</ConfirmAction>

<Dialog.Root bind:open={reporting}>
  <Dialog.Content class="sm:max-w-md" onCloseAutoFocus={reportFocus.restore}>
    <form
      method="POST"
      action="?/report"
      class="flex flex-col gap-4"
      use:enhance={({ cancel }) => {
        if (sending) return cancel();
        sending = true;
        return async ({ result, update }) => {
          sending = false;
          if (result.type === "success") reporting = false;
          await update();
        };
      }}
    >
      <input type="hidden" name="did" value={did} />
      <Dialog.Header>
        <Dialog.Title>Report {name}</Dialog.Title>
        <Dialog.Description>
          unset's moderators review every report. {name} isn't told who reported them.
        </Dialog.Description>
      </Dialog.Header>
      <Field.Set>
        <Field.Legend variant="label">What's wrong?</Field.Legend>
        <RadioGroup.Root name="reason" required class="gap-3">
          {#each Object.entries(REPORT_REASONS) as [value, label] (value)}
            <Field.Field orientation="horizontal">
              <RadioGroup.Item {value} id="report-{value}" />
              <Field.Label for="report-{value}" class="font-normal">{label}</Field.Label>
            </Field.Field>
          {/each}
        </RadioGroup.Root>
      </Field.Set>
      <Field.Field>
        <Field.Label for="report-details">Anything moderators should know (optional)</Field.Label>
        <Textarea id="report-details" name="details" maxlength={2000} rows={3} />
      </Field.Field>
      {#if reportError}
        <p role="alert" class="text-destructive text-sm">{reportError}</p>
      {/if}
      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}<Button {...props} type="button" variant="outline">Cancel</Button>{/snippet}
        </Dialog.Close>
        <Button type="submit" aria-disabled={sending}>Send report</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
