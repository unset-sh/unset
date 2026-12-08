<!--
  A destructive action that asks first, with and without script (Alex, 2026-12-07). Its opener is a link to the same
  page with `?confirm=<key>`: with no script that page shows the question in place as a plain form, and Cancel is a
  link back. With script the opener calls `openFrom(element)` instead, and the question is shadcn-svelte's
  AlertDialog; the form posts through `use:enhance`. However it closes, focus goes back to the element that opened it,
  or, when the answer removed that element, to the nearest control still there (focus-return.ts).
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { enhance } from "$app/forms";
  import { page } from "$app/state";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { withoutConfirm } from "./confirm-href.ts";
  import { focusReturn } from "./focus-return.ts";

  let {
    key,
    title,
    description,
    action,
    confirmLabel,
    cancelLabel = "Cancel",
    fields,
  }: {
    /** The `confirm` query value that shows this question with no script. */
    key: string;
    title: string;
    description: string;
    /** The form's action, such as "?/friend". */
    action: string;
    confirmLabel: string;
    cancelLabel?: string;
    /** The form's hidden inputs. */
    fields?: Snippet;
  } = $props();

  let open = $state(false);
  let working = $state(false);
  const focus = focusReturn();

  const inline = $derived(page.url.searchParams.get("confirm") === key);

  /** Opens the question; focus comes back to `element` when it closes. */
  export function openFrom(element: HTMLElement | null) {
    focus.from(element);
    open = true;
  }
</script>

{#if inline}
  <div class="order-last flex basis-full justify-end" data-confirm-inline>
    <Card.Root class="w-full max-w-md" role="region" aria-labelledby="confirm-{key}-title">
      <form method="POST" {action} class="contents">
        {@render fields?.()}
        <Card.Header>
          <Card.Title id="confirm-{key}-title">{title}</Card.Title>
          <Card.Description>{description}</Card.Description>
        </Card.Header>
        <Card.Footer class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive">{confirmLabel}</Button>
          <Button href={withoutConfirm(page.url)} variant="outline">{cancelLabel}</Button>
        </Card.Footer>
      </form>
    </Card.Root>
  </div>
{/if}

<AlertDialog.Root bind:open>
  <AlertDialog.Content onCloseAutoFocus={focus.restore}>
    <form
      method="POST"
      {action}
      use:enhance={() => {
        working = true;
        // Closed as soon as the answer is in; redrawing the page behind it can take seconds.
        return async ({ update }) => {
          open = false;
          working = false;
          await update();
        };
      }}
    >
      {@render fields?.()}
      <AlertDialog.Header>
        <AlertDialog.Title>{title}</AlertDialog.Title>
        <AlertDialog.Description>{description}</AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer class="mt-4">
        <AlertDialog.Cancel type="button">{cancelLabel}</AlertDialog.Cancel>
        <Button type="submit" variant="destructive" disabled={working}>{working ? "Working…" : confirmLabel}</Button>
      </AlertDialog.Footer>
    </form>
  </AlertDialog.Content>
</AlertDialog.Root>
