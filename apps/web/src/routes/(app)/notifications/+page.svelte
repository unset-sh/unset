<!--
  The notifications page. A row is a link to its detail. Dismissing is a plain form, so it works with no script.
  On a wide screen the list sits beside the detail. On a phone the detail replaces the list until Back.
  There is no drag handle: the split is a fixed two-fifths / three-fifths grid.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { staticRoute } from "#lib/static-route.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { RequestCard } from "@unset-sh/ui/components/request-card/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import { holdFocus } from "#lib/components/keep-focus.ts";
  import { timeText } from "#lib/notifications/view.ts";
  import type { NotificationView } from "#lib/notifications/view.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();

  const inbox = $derived(data.inbox);
  const entries = $derived(inbox?.entries ?? []);
  const chosen = $derived(entries.find((entry) => entry.id === data.chosen) ?? null);
  const newest = $derived(entries[0]);
  const listClass = $derived(chosen === null ? "" : "max-md:hidden");
  /** How many entries are ticked, once the member has ticked any; null until then, so the button works with no script. */
  let selected = $state<number | null>(null);
  const detailClass = $derived(chosen === null ? "hidden md:block" : "");
</script>

<svelte:head><title>Notifications · Unset</title></svelte:head>

<h1 class="mb-4 text-2xl font-semibold tracking-tight">Notifications</h1>

{#if data.requests === null}
  <p role="status" class="text-muted-foreground mb-4 text-sm">
    Follow and friend requests could not be loaded right now. Try again.
  </p>
{:else if data.requests.length > 0}
  <section aria-labelledby="requests-title" class="mb-6">
    <h2 id="requests-title" class="mb-2 text-lg font-semibold">Requests</h2>
    <ul class="m-0 flex list-none flex-col gap-2 p-0">
      {#each data.requests as request (`${request.kind}:${request.did}`)}
        {@const name = request.displayName ?? (request.handle ? `@${request.handle}` : "A member")}
        {@const answered =
          form && "answered" in form && form.answered?.did === request.did && form.answered.kind === request.kind
            ? form.answered
            : null}
        <li>
          <RequestCard
            {name}
            detail={request.kind === "follow" ? "Wants to follow you." : "Wants to be friends."}
            href={resolve("/(app)/@[actor=actor]", { actor: request.handle ?? request.did })}
            status={answered === null ? null : `You ${answered.approved ? "approved" : "denied"} ${name}.`}
          >
            {#snippet media()}<MemberAvatar did={request.did} size={40} avatar={null} />{/snippet}
            {#snippet actions()}
              <!-- The answer stays on its card: the status line reads it out, so the list is not reloaded under it. -->
              <form
                method="POST"
                action="?/answer"
                class="flex gap-2"
                use:enhance={({ formElement }) => {
                  const restore = holdFocus(formElement);
                  return async ({ update }) => {
                    await update({ invalidateAll: false, reset: false });
                    await restore();
                  };
                }}
              >
                <input type="hidden" name="did" value={request.did} />
                <input type="hidden" name="kind" value={request.kind} />
                <Button type="submit" name="answer" value="approve" size="sm">Approve</Button>
                <Button type="submit" name="answer" value="deny" variant="outline" size="sm">Deny</Button>
              </form>
            {/snippet}
          </RequestCard>
        </li>
      {/each}
    </ul>
  </section>
{/if}

{#if inbox === null}
  <p class="text-sm text-muted-foreground">Your notifications could not be loaded right now. Try again.</p>
{:else}
  {#if form?.error}
    <Alert.Root variant="destructive" class="mb-4"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
  {/if}
  {#if entries.length === 0}
    <p class="text-sm text-muted-foreground">No notifications.</p>
  {:else}
    <div class="grid grid-cols-[minmax(0,1fr)] items-start gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section class={listClass} aria-labelledby="notification-list-title">
        <h2 id="notification-list-title" class="sr-only">List</h2>
        <form
          method="POST"
          action="?/dismissSelected"
          class="flex flex-col gap-2"
          onchange={(event) => (selected = event.currentTarget.querySelectorAll("input[name=id]:checked").length)}
        >
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            {#each entries as entry (entry.id)}
              <li>
                <div class="flex items-start gap-2 rounded-md px-1 py-2 hover:bg-muted">
                  <input
                    class="size-6 shrink-0"
                    type="checkbox"
                    name="id"
                    value={entry.id}
                    aria-label="Select {entry.title}"
                  />
                  <a
                    class="min-w-0 flex-1 text-inherit no-underline"
                    href="{resolve('/(app)/notifications')}?n={entry.id}"
                    aria-current={entry.id === data.chosen ? "page" : undefined}
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <Icon name={entry.icon} size={16} />
                      {#if !entry.seen}
                        <span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-foreground"></span>
                        <span class="sr-only">Unread:</span>
                      {/if}
                      <span class="truncate {entry.seen ? 'text-muted-foreground' : 'font-semibold'}"
                        >{entry.title}</span
                      >
                    </span>
                    <span class="mt-0.5 block truncate text-sm text-muted-foreground">{entry.hint}</span>
                    <time class="text-xs text-muted-foreground" datetime={entry.sentAt}>{timeText(entry.sentAt)}</time>
                  </a>
                </div>
              </li>
            {/each}
          </ul>
          <div class="flex flex-wrap gap-2">
            <Button type="submit" variant="outline" size="sm" disabled={selected === 0}>Dismiss selected</Button>
            {#if newest !== undefined}
              <!-- Dismiss all asks first, in a popover that needs no script; its confirm button submits #dismiss-all. -->
              <Button type="button" variant="outline" size="sm" popovertarget="dismiss-all-confirm">Dismiss all…</Button
              >
            {/if}
          </div>
        </form>
        {#if newest !== undefined}
          <form id="dismiss-all" method="POST" action="?/dismissAll">
            <input type="hidden" name="upTo" value={newest.id} />
          </form>
          <div
            id="dismiss-all-confirm"
            popover="auto"
            role="dialog"
            aria-labelledby="dismiss-all-title"
            class="m-auto w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border bg-popover p-5 text-popover-foreground shadow-md open:flex"
          >
            <h2 id="dismiss-all-title" class="text-base font-medium">Dismiss all notifications?</h2>
            <p class="text-sm text-muted-foreground">
              Every notification is removed, older ones included. This cannot be undone.
            </p>
            <div class="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                popovertarget="dismiss-all-confirm"
                popovertargetaction="hide">Keep notifications</Button
              >
              <Button type="submit" variant="destructive" size="sm" form="dismiss-all">Dismiss all</Button>
            </div>
          </div>
        {/if}
        {#if inbox.more}
          <p class="mt-3 text-xs text-muted-foreground">
            Older notifications are not listed. Dismiss all removes those too. Each one is deleted after 30 days.
          </p>
        {/if}
      </section>
      <section class="{detailClass} rounded-lg border p-4" aria-labelledby="notification-detail-title">
        {#if chosen === null}
          <h2 id="notification-detail-title" class="text-base font-medium">Select a notification</h2>
          <p class="mt-2 text-sm text-muted-foreground">Choose an entry to read it.</p>
        {:else}
          {@render detail(chosen)}
        {/if}
      </section>
    </div>
  {/if}
{/if}

{#snippet detail(entry: NotificationView)}
  <h2 id="notification-detail-title" class="flex items-center gap-2 text-lg font-medium">
    <Icon name={entry.icon} size={20} />{entry.title}
  </h2>
  <time class="text-sm text-muted-foreground" datetime={entry.sentAt}>{timeText(entry.sentAt)}</time>
  <p class="mt-3 text-sm">{entry.body}</p>
  <div class="mt-4 flex flex-wrap gap-2">
    <Button href={resolve(...staticRoute(entry.href))} size="sm">{entry.action}</Button>
    <form method="POST" action="?/dismiss">
      <input type="hidden" name="id" value={entry.id} />
      <IconButton type="submit" variant="outline" icon="close" label="Dismiss this notification" />
    </form>
    <a class="self-center text-sm underline md:hidden" href={resolve("/(app)/notifications")}>Back to the list</a>
  </div>
{/snippet}
