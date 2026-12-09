<!--
  A visitor's "More" menu on someone's page: mute or unmute, block (after a confirmation) or unblock, and report to
  Unset's moderators. Blocks and mutes are private: the other member is not told. It works with no script (Alex,
  2026-12-08): the menu is a NativePopover of plain forms and links, Block opens ConfirmAction's `?confirm=block`
  question and Report the same way shows its form in place (`?confirm=report`). With script those two open dialogs
  instead, and focus goes back to More after each.
-->
<script lang="ts">
  import { enhance, type SubmitFunction } from "$app/forms";
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { NativePopover } from "@unset-sh/ui/components/native-popover/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as RadioGroup from "@unset-sh/ui/components/ui/radio-group/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import ConfirmAction from "#lib/components/confirm/confirm-action.svelte";
  import { confirmHref, withoutConfirm } from "#lib/components/confirm/confirm-href.ts";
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

  const menuId = $props.id();
  let menu = $state<HTMLElement | null>(null);
  let moreButton = $state<HTMLElement | null>(null);
  let blocking = $state<ConfirmAction>();
  let reporting = $state(false);
  const reportFocus = focusReturn();
  let sending = $state(false);

  // With no script a refused report reloads the page at `?/report`, so the form shows in place again with its error.
  const reportInline = $derived(
    !reporting && (page.url.searchParams.get("confirm") === "report" || reportError !== undefined),
  );

  const closingMenu: SubmitFunction = (input) => {
    menu?.hidePopover();
    return keepFocus(input);
  };

  function opening(event: MouseEvent, open: () => void) {
    event.preventDefault();
    menu?.hidePopover();
    open();
  }

  const item = "w-full justify-start gap-2 pointer-coarse:min-h-11";
</script>

{#snippet reportFields(prefix: string)}
  <input type="hidden" name="did" value={did} />
  <Field.Set>
    <Field.Legend variant="label">What's wrong?</Field.Legend>
    <RadioGroup.Root name="reason" required class="gap-3">
      {#each Object.entries(REPORT_REASONS) as [value, label] (value)}
        <Field.Field orientation="horizontal">
          <RadioGroup.Item {value} id="{prefix}-{value}" />
          <Field.Label for="{prefix}-{value}" class="font-normal">{label}</Field.Label>
        </Field.Field>
      {/each}
    </RadioGroup.Root>
  </Field.Set>
  <Field.Field>
    <Field.Label for="{prefix}-details">Anything moderators should know (optional)</Field.Label>
    <Textarea id="{prefix}-details" name="details" maxlength={2000} rows={3} />
  </Field.Field>
  {#if reportError}
    <p role="alert" class="text-destructive text-sm">{reportError}</p>
  {/if}
{/snippet}

<div class="[anchor-name:--safety-more]">
  <IconButton bind:ref={moreButton} variant="ghost" icon="more" label="More for {name}" popovertarget={menuId} />
</div>
<NativePopover
  id={menuId}
  bind:ref={menu}
  aria-label="More for {name}"
  class="w-56 max-w-[calc(100vw-2rem)] gap-0 p-1 [position-anchor:--safety-more] [position-area:bottom_span-left]"
>
  {#if blocked}
    <form method="POST" action="?/block" use:enhance={closingMenu}>
      <input type="hidden" name="did" value={did} />
      <input type="hidden" name="on" value="0" />
      <Button type="submit" variant="ghost" class={item}><Icon name="tabler:user-x" size={16} />Unblock</Button>
    </form>
  {:else}
    <form method="POST" action="?/mute" use:enhance={closingMenu}>
      <input type="hidden" name="did" value={did} />
      <input type="hidden" name="on" value={muted ? "0" : "1"} />
      <Button type="submit" variant="ghost" class={item}>
        <Icon name={muted ? "tabler:volume" : "tabler:volume-off"} size={16} />{muted ? "Unmute" : "Mute"}
      </Button>
    </form>
    <Button
      href={confirmHref(page.url, "block")}
      variant="ghost"
      class={item}
      onclick={(event: MouseEvent) => opening(event, () => blocking?.openFrom(moreButton))}
    >
      <Icon name="tabler:user-x" size={16} />Block
    </Button>
  {/if}
  <div role="separator" class="bg-border -mx-1 my-1 h-px"></div>
  <Button
    href={confirmHref(page.url, "report")}
    variant="ghost"
    class="{item} text-destructive hover:text-destructive"
    onclick={(event: MouseEvent) => opening(event, () => (reportFocus.from(moreButton), (reporting = true)))}
  >
    <Icon name="warning" size={16} />Report
  </Button>
</NativePopover>

<ConfirmAction
  bind:this={blocking}
  key="block"
  action="?/block"
  title="Block {name}?"
  description="You stop following each other and stop being friends, and they can't send you requests or see your pages for followers, friends or close friends. You won't see them on Unset. They aren't told. Your public page stays public."
  confirmLabel="Block"
>
  {#snippet fields()}
    <input type="hidden" name="did" value={did} />
    <input type="hidden" name="on" value="1" />
  {/snippet}
</ConfirmAction>

{#if reportInline}
  <div class="order-last flex basis-full justify-end" data-confirm-inline>
    <Card.Root class="w-full max-w-md" role="region" aria-labelledby="report-inline-title">
      <form method="POST" action="?/report" class="contents">
        <Card.Header>
          <Card.Title id="report-inline-title">Report {name}</Card.Title>
          <Card.Description
            >Unset's moderators review every report. {name} isn't told who reported them.</Card.Description
          >
        </Card.Header>
        <Card.Content class="flex flex-col gap-4">{@render reportFields("report-inline")}</Card.Content>
        <Card.Footer class="flex flex-wrap gap-2">
          <Button type="submit">Send report</Button>
          <Button href={withoutConfirm(page.url)} variant="outline">Cancel</Button>
        </Card.Footer>
      </form>
    </Card.Root>
  </div>
{/if}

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
      <Dialog.Header>
        <Dialog.Title>Report {name}</Dialog.Title>
        <Dialog.Description>
          Unset's moderators review every report. {name} isn't told who reported them.
        </Dialog.Description>
      </Dialog.Header>
      {@render reportFields("report")}
      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}<Button {...props} type="button" variant="outline">Cancel</Button>{/snippet}
        </Dialog.Close>
        <Button type="submit" aria-disabled={sending}>Send report</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
