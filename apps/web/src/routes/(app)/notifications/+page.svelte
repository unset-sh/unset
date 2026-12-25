<!--
  The notifications page. Rows and filters are links, so both work with no script. Pending friend requests
  are rows too, answered in their detail. The server filters before it pages, so each filter has older pages of its own.
  Looking marks nothing: an entry stays unread until "Mark all as read".
-->
<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import ConfirmAction from "#lib/components/confirm/confirm-action.svelte";
  import { confirmHref } from "#lib/components/confirm/confirm-href.ts";
  import { actorName, hasName, profilePath } from "#lib/profile/path.ts";
  import { staticRoute } from "#lib/static-route.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as DropdownMenu from "@unset-sh/ui/components/ui/dropdown-menu/index.js";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import { focus, holdFocus } from "#lib/components/keep-focus.ts";
  import { agoText, pointsAtRequest, timeText } from "#lib/notifications/view.ts";
  import type { NotificationView } from "#lib/notifications/view.ts";
  import type { PageProps } from "./$types";
  import { FILTERS, isWholeInbox } from "./query.ts";

  let { data, form }: PageProps = $props();

  const inbox = $derived(data.inbox);
  const requests = $derived(data.requests ?? []);
  const filter = $derived(data.filter);
  // Requests are no part of the older pages, which page on their own.
  const listedRequests = $derived(
    data.older === null && (filter === "all" || filter === "requests" || filter === "people") ? requests : [],
  );
  // A request's pointer is left out where the request itself is listed, so it shows once.
  const shown = $derived((inbox?.entries ?? []).filter((entry) => !pointsAtRequest(entry, listedRequests)));
  /** The newest entry the page was given, on the one page that acts on the whole inbox: what arrives later is not covered. */
  const newest = $derived(isWholeInbox(filter, data.older) ? inbox?.entries[0] : undefined);
  /** Whether an entry is unread, as far as the page can tell: older pages may hold some. */
  const mayHaveUnread = $derived(inbox !== null && (inbox.next !== null || inbox.entries.some((entry) => !entry.seen)));
  /**
   * What the list, read again after marking, shows of it. The server marks nothing when the entry named is gone or one
   * before it is still held back, and its count leaves out senders kept off the badge, so only a list that ends here
   * speaks for everything.
   */
  const markedText = $derived.by(() => {
    if (inbox === null) return null;
    if (inbox.count > 0 || inbox.entries.some((entry) => !entry.seen)) return "Some notifications are still unread.";
    return inbox.next === null && !inbox.heldBack
      ? "Everything is marked as read."
      : "The notifications listed here are marked as read.";
  });
  const chosen = $derived(inbox?.entries.find((entry) => entry.id === data.chosen) ?? null);
  const chosenRequest = $derived(requests.find((request) => `${request.kind}:${request.did}` === data.request) ?? null);
  const open = $derived(chosen !== null || chosenRequest !== null);
  // A request's name is only unique for its sender, so both say which one it is.
  // A failed answer to the request on screen is shown beside it, not again at the top.
  const answerFailed = $derived(
    !!form &&
      "request" in form &&
      "did" in form &&
      form.did === chosenRequest?.did &&
      form.request === chosenRequest?.request,
  );
  let now = $state(Date.now());
  $effect(() => {
    const tick = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(tick);
  });

  const STILL_TELLING = "We're still telling your data server.";
  const STILL_FRIENDS = "Declining a request doesn't end a friendship, so nothing was changed.";
  const REQUESTS_PROBLEM = "Your friend requests couldn't be loaded";

  /** Whether requests are left that this part of the inbox does not list. */
  const moreRequests = $derived((data.nextPart ?? null) !== null);
  /** Whether the page was given every request there is: only then is one that is not among them gone. */
  const hasAllRequests = $derived(data.requests !== null && !data.requestsIncomplete && !data.part && !moreRequests);
  const NO_REQUESTS = $derived(moreRequests ? "No requests found so far" : "No pending requests");

  /** The query of a link that keeps the filter and page (selection mode, part of the requests) and adds `extra`: "f=unread&n=…". */
  const queryOf = (extra: Record<string, string>, keep = true) => {
    const kept: Record<string, string> = {
      ...(keep && filter !== "all" ? { f: filter } : {}),
      ...(keep && data.older !== null ? { older: data.older } : {}),
      ...(keep && data.selecting ? { select: "1" } : {}),
      ...(keep && data.part ? { more: data.part } : {}),
      ...extra,
    };
    const query = Object.entries(kept)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
    return query;
  };

  /** This filter, as a query of its own. */
  const ofFilter = $derived<Record<string, string>>(filter === "all" ? {} : { f: filter });
  /** Where a dismissal returns: this filter, and this page of it. */
  const returnQuery = $derived(queryOf({ ...ofFilter, ...(data.older === null ? {} : { older: data.older }) }, false));

  /** An answer is on its way: the buttons say so to a screen reader. */
  let answering = $state(false);
  let dismissAll = $state<ReturnType<typeof ConfirmAction>>();
  let moreButton = $state<HTMLElement | null>(null);
  /**
   * How many entries are ticked, once the member has ticked any on this page of this filter; null until then, so the button
   * works with no script.
   */
  let ticked = $state<{ readonly on: string; readonly count: number } | null>(null);
  const selected = $derived(ticked?.on === returnQuery ? ticked.count : null);

  const tab =
    "relative flex min-h-6 shrink-0 items-center gap-1.5 px-1 pb-2 text-sm pointer-coarse:min-h-11 text-muted-foreground no-underline hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-0 aria-[current=page]:after:-bottom-px aria-[current=page]:after:h-0.5 aria-[current=page]:after:rounded-sm aria-[current=page]:after:bg-primary";
  const row =
    "flex min-w-0 flex-1 items-start gap-3 rounded-md px-2 py-2.5 text-inherit no-underline hover:bg-muted aria-[current=page]:bg-muted";
</script>

<svelte:head><title>Notifications · unset</title></svelte:head>

<div class="mb-4 flex items-center justify-between gap-2">
  <h1 class="text-2xl font-semibold tracking-tight">Notifications</h1>
  <div class="flex items-center gap-2">
    {#if newest !== undefined && mayHaveUnread}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("?/seen")}
        use:enhance={({ formElement }) => {
          const restore = holdFocus(formElement);
          return async ({ update }) => {
            // Stays where the member is, with what they opened.
            await update({ navigate: false });
            await restore();
          };
        }}
      >
        <input type="hidden" name="upTo" value={newest.id} />
        <Button type="submit" variant="outline" size="sm">Mark all as read</Button>
      </form>
    {/if}
    {#if shown.length > 0 || newest !== undefined}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton
              {...props}
              bind:ref={moreButton}
              type="button"
              variant="ghost"
              icon="more"
              label="More notification actions"
            />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content class="w-56" align="end" collisionPadding={8}>
          <DropdownMenu.Item>
            {#snippet child({ props })}
              <a {...props} href={resolve(`/(app)/notifications?${queryOf({ select: "1" })}`)}
                ><Icon name="done" size={16} />Select notifications</a
              >
            {/snippet}
          </DropdownMenu.Item>
          {#if newest !== undefined}
            <DropdownMenu.Separator />
            <DropdownMenu.Item variant="destructive" onSelect={() => dismissAll?.openFrom(moreButton)}>
              <Icon name="delete" size={16} />Dismiss all…
            </DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  </div>
</div>

<nav aria-label="Filter notifications" class="mb-5 flex gap-5 overflow-x-auto border-b">
  {#each FILTERS as [key, label] (key)}
    {@const count = key === "requests" ? requests.length : 0}
    <a
      href={resolve(`/(app)/notifications?${queryOf(key === "all" ? {} : { f: key }, false)}`)}
      aria-current={filter === key ? "page" : undefined}
      class={tab}
    >
      {label}{#if count > 0}<span class="text-muted-foreground tabular-nums">{count}</span>{/if}
    </a>
  {/each}
</nav>

<!-- Always on the page, so a change of its text is read out. -->
<div role="status" class="text-sm text-muted-foreground">
  {#if form && "seen" in form && markedText !== null}
    <!-- New for each answer: the button that was pressed may be gone, and the focus with it. -->
    {#key form}<p tabindex="-1" class="mb-4" {@attach focus}>{markedText}</p>{/key}
  {/if}
</div>

{#if form?.error && !("answered" in form) && !answerFailed}
  <Alert.Root variant="destructive" class="mb-4"><Alert.Description>{form.error}</Alert.Description></Alert.Root>
{/if}
<!-- Without script the answer reloads the page, where the request is no longer listed: the outcome shows here. -->
{#if form && "answered" in form && form.answered && chosenRequest === null}
  <Alert.Root class="mb-4" role="status">
    <Alert.Description>
      {#if "friends" in form.answered}
        You are friends already. {STILL_FRIENDS}
        {@render endFriendship(form.answered.did)}
      {:else}
        {form.answered.approved
          ? "Request accepted."
          : `Request declined. They aren't told.${form.answered.waiting ? ` ${STILL_TELLING}` : ""}`}
      {/if}
    </Alert.Description>
  </Alert.Root>
{/if}

{#if inbox === null}
  <LoadProblem
    class="mb-4"
    title={data.requests === null
      ? "Your notifications and requests couldn't be loaded"
      : "Your notifications couldn't be loaded"}
  />
{/if}

{#if inbox?.heldBack}
  <Alert.Root class="mb-4" role="status">
    <Alert.Title>Some notifications are waiting</Alert.Title>
    <Alert.Description>
      <p>We couldn't read which senders you hide, so we're holding the rest back. Security notices always show.</p>
      <a href={resolve("/(app)/settings/notifications")} class="underline underline-offset-4"
        >Check notification settings</a
      >
    </Alert.Description>
  </Alert.Root>
{/if}

{#if inbox === null && listedRequests.length === 0}
  {#if filter === "requests" && data.requests !== null}
    <p class="text-sm text-muted-foreground">{NO_REQUESTS}.</p>
  {/if}
{:else if shown.length === 0 && listedRequests.length === 0}
  {#if data.older !== null}
    <section class="max-w-md rounded-lg border p-5">
      <h2 class="text-lg font-medium">{inbox?.heldBack ? "Nothing to list yet" : "No older notifications"}</h2>
      <p class="mt-2 text-sm text-muted-foreground">Each notification is deleted after 30 days.</p>
      <Button
        href={resolve(`/(app)/notifications?${queryOf(ofFilter, false)}`)}
        variant="outline"
        size="sm"
        class="mt-4">Show newest notifications</Button
      >
    </section>
  {:else if filter === "unread"}
    <section class="max-w-md rounded-lg border p-5">
      <h2 class="text-lg font-medium">{inbox?.heldBack ? "Nothing to list yet" : "You’re all caught up"}</h2>
      <p class="mt-2 text-sm text-muted-foreground">
        {inbox?.heldBack ? "" : "No unread notifications."} You can still find read notifications in All.
      </p>
      <Button href={resolve(`/(app)/notifications?${queryOf({}, false)}`)} variant="outline" size="sm" class="mt-4"
        >Show all notifications</Button
      >
    </section>
  {:else if filter === "requests" && data.requests === null}
    <LoadProblem title={REQUESTS_PROBLEM} />
  {:else if filter === "requests"}
    <section class="max-w-md rounded-lg border p-5">
      <h2 class="text-lg font-medium">{NO_REQUESTS}</h2>
      <p class="mt-2 text-sm text-muted-foreground">
        When someone asks to follow you or to be friends, you answer them here.
      </p>
    </section>
  {:else if filter !== "all"}
    <section class="max-w-md rounded-lg border p-5">
      <h2 class="text-lg font-medium">{inbox?.heldBack ? "Nothing to list yet" : "Nothing here right now"}</h2>
      <p class="mt-2 text-sm text-muted-foreground">
        {filter === "plugins"
          ? "Notices from plugins you installed show up here."
          : filter === "communities"
            ? "Requests to join communities you run, and being let into one, show up here."
            : filter === "security"
              ? "Sign-ins from new browsers and changes to your Messages keys show up here."
              : "New followers and answers to your requests show up here."}
      </p>
      <Button href={resolve(`/(app)/notifications?${queryOf({}, false)}`)} variant="outline" size="sm" class="mt-4"
        >Show all notifications</Button
      >
    </section>
  {:else}
    <section class="max-w-md rounded-lg border p-5">
      <h2 class="text-lg font-medium">{inbox?.heldBack ? "Nothing to list yet" : "No notifications yet"}</h2>
      <p class="mt-2 text-sm text-muted-foreground">
        Friend requests, answers to yours and account alerts show up here.
      </p>
      <Button href={resolve("/(app)/explore")} variant="outline" size="sm" class="mt-4">Find people</Button>
    </section>
  {/if}
{:else}
  <div class="grid grid-cols-[minmax(0,1fr)] items-start gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
    <section class={open ? "max-md:hidden" : ""} aria-labelledby="notification-list-title">
      <h2 id="notification-list-title" class="sr-only">List</h2>
      {#if data.requests === null && filter === "all"}
        <LoadProblem class="mb-2" title={REQUESTS_PROBLEM} />
      {/if}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened(`?/dismissSelected&${returnQuery}`)}
        class="flex flex-col gap-2"
        onchange={(event) =>
          (ticked = {
            on: returnQuery,
            count: event.currentTarget.querySelectorAll("input[name=id]:checked").length,
          })}
      >
        <ul class="m-0 flex list-none flex-col gap-1 p-0">
          {#each listedRequests as request (`${request.kind}:${request.did}`)}
            {@const key = `${request.kind}:${request.did}`}
            <li>
              <a
                class={row}
                href={resolve(`/(app)/notifications?${queryOf({ r: key })}`)}
                data-sveltekit-keepfocus
                aria-current={data.request === key ? "page" : undefined}
              >
                <Icon name="tabler:users-plus" size={20} class="mt-0.5 shrink-0" />
                <span class="min-w-0">
                  <span class="block font-medium [overflow-wrap:anywhere]"
                    ><span dir="auto">{actorName(request)}</span><OfficialBadge did={request.did} />
                    wants to be friends</span
                  >
                  <span class="block text-xs text-muted-foreground"
                    >{#if request.handle && hasName(request)}@{request.handle} ·
                    {/if}Friend request · {agoText(request.createdAt, now)}</span
                  >
                </span>
              </a>
            </li>
          {/each}
          {#each shown as entry (entry.id)}
            <li class="flex items-start gap-2">
              {#if data.selecting}
                <span class="mt-3 flex">
                  <NativeCheckbox name="id" value={entry.id} aria-label="Select {entry.title}" />
                </span>
              {/if}
              <a
                class={row}
                href={resolve(`/(app)/notifications?${queryOf({ n: entry.id })}`)}
                data-sveltekit-keepfocus
                aria-current={entry.id === data.chosen ? "page" : undefined}
              >
                <Icon name={entry.icon} size={20} class="mt-0.5 shrink-0" />
                <span class="min-w-0">
                  <span class="block [overflow-wrap:anywhere] {entry.seen ? '' : 'font-medium'}">{entry.title}</span>
                  <span class="block text-xs text-muted-foreground">
                    {#if !entry.seen}<span class="text-foreground">Unread</span> ·{/if}
                    <time datetime={entry.sentAt} title={timeText(entry.sentAt)}>{agoText(entry.sentAt, now)}</time>
                  </span>
                  <span class="mt-0.5 block truncate text-sm text-muted-foreground">{entry.hint}</span>
                </span>
              </a>
            </li>
          {/each}
        </ul>
        {#if data.selecting && shown.length > 0}
          <div class="flex flex-wrap gap-2">
            <Button type="submit" variant="outline" size="sm" disabled={selected === 0}>Dismiss selected</Button>
            {#if newest !== undefined}
              <Button
                href={confirmHref(page.url, "dismiss-all")}
                variant="outline"
                size="sm"
                onclick={(event: MouseEvent) => {
                  event.preventDefault();
                  dismissAll?.openFrom(event.currentTarget as HTMLElement);
                }}>Dismiss all…</Button
              >
            {/if}
            <Button href={resolve(`/(app)/notifications?${returnQuery}`)} variant="ghost" size="sm">Cancel</Button>
          </div>
          <p class="px-2 text-xs text-muted-foreground">Another filter or page starts with nothing selected.</p>
        {:else if shown.length > 0}
          <a
            class="self-start px-2 text-sm text-muted-foreground"
            href={resolve(`/(app)/notifications?${queryOf({ select: "1" })}`)}>Select notifications…</a
          >
        {/if}
      </form>
      {#if data.older !== null || (inbox !== null && inbox.next !== null)}
        <nav aria-label="Pages of notifications" class="mt-3 flex flex-wrap gap-x-4 gap-y-1 px-2 text-sm">
          {#if data.older !== null}
            <a data-role="text-link" href={resolve(`/(app)/notifications?${queryOf(ofFilter, false)}`)}
              >Show newest notifications</a
            >
          {/if}
          {#if inbox !== null && inbox.next !== null}
            <a
              data-role="text-link"
              href={resolve(`/(app)/notifications?${queryOf({ ...ofFilter, older: inbox.next }, false)}`)}
              >Show older notifications</a
            >
          {/if}
        </nav>
      {/if}
      {#if newest !== undefined && inbox !== null && inbox.next !== null}
        <p class="mt-2 px-2 text-xs text-muted-foreground">
          Mark all as read and Dismiss all cover older notifications too. Each one is deleted after 30 days.
        </p>
      {/if}
    </section>
    <section class="{open ? '' : 'hidden md:block'} rounded-lg border p-5" aria-labelledby="notification-detail-title">
      {#if chosenRequest !== null}
        {@render requestDetail(chosenRequest)}
      {:else if chosen !== null}
        {@render detail(chosen)}
      {:else}
        <h2 id="notification-detail-title" class="text-base font-medium">Select a notification</h2>
        <p class="mt-2 text-sm text-muted-foreground">Choose an entry to read it.</p>
      {/if}
    </section>
  </div>
{/if}

{#if moreRequests && !open && data.older === null && (filter === "all" || filter === "requests" || filter === "people")}
  <p class="mt-4 text-sm text-muted-foreground">
    Your inbox is long, so its requests are read a part at a time.
    <a data-role="text-link" href={resolve(`/(app)/notifications?${queryOf({ more: data.nextPart ?? "" })}`)}
      >Show more requests</a
    >
  </p>
{/if}

{#if newest !== undefined}
  <ConfirmAction
    bind:this={dismissAll}
    key="dismiss-all"
    action={asOpened(`?/dismissAll&${returnQuery}`)}
    title="Dismiss all notifications?"
    description="This permanently removes all notifications, including older ones not shown. It cannot be undone. Security notices stay in your other browsers. Pending friend requests are not answered by dismissal."
    confirmLabel="Dismiss all"
    cancelLabel="Keep notifications"
  >
    {#snippet fields()}<input type="hidden" name="upTo" value={newest.id} />{/snippet}
  </ConfirmAction>
{/if}

{#snippet back()}
  <a class="mb-3 inline-flex items-center gap-1 text-sm md:hidden" href={resolve(`/(app)/notifications?${queryOf({})}`)}
    ><Icon name="back" size={16} />Back</a
  >
{/snippet}

{#snippet detail(entry: NotificationView)}
  {@render back()}
  <h2 id="notification-detail-title" class="flex items-center gap-2 text-xl font-medium">
    <Icon name={entry.icon} size={20} class="shrink-0" /><span class="min-w-0 [overflow-wrap:anywhere]"
      >{entry.title}</span
    >
  </h2>
  <p class="text-sm [overflow-wrap:anywhere] text-muted-foreground">
    {#if entry.handle !== undefined}@{entry.handle} ·{/if}
    <time datetime={entry.sentAt} title={timeText(entry.sentAt)}>{agoText(entry.sentAt, now)}</time>
  </p>
  <p class="mt-3 text-sm [overflow-wrap:anywhere]">{entry.body}</p>
  <div class="mt-4 flex flex-wrap items-center gap-2">
    {#if entry.plugin !== undefined}
      <Button
        href="{resolve('/(app)/plugins/[name]', { name: entry.plugin.name })}{entry.plugin.at === undefined
          ? ''
          : `?${new URLSearchParams({ at: entry.plugin.at })}`}"
        size="sm">{entry.action}</Button
      >
    {:else if entry.community !== undefined}
      <span class="flex flex-wrap items-center gap-2">
        <Button
          href="{resolve('/(app)/communities/[actor=actor]', { actor: entry.community })}{entry.reason ===
          'community_join_request'
            ? '?tab=activity'
            : ''}"
          size="sm">{entry.action}</Button
        >
        <Button href="{resolve('/(app)/settings/notifications')}#communities-title" variant="ghost" size="sm"
          >Notification choices</Button
        >
      </span>
    {:else if entry.href !== "/(app)/notifications"}
      <Button href={resolve(...staticRoute(entry.href))} size="sm">{entry.action}</Button>
    {:else}
      {@const own = requests.find((request) => pointsAtRequest(entry, [request]))}
      {#if own !== undefined}
        <Button
          href={resolve(
            `/(app)/notifications?${queryOf({ r: `${own.kind}:${own.did}`, ...(data.part ? { more: data.part } : {}) }, false)}`,
          )}
          size="sm">{entry.action}</Button
        >
      {:else if entry.reason === "friend_request"}
        <!-- An old entry does not say whose request it is about, so it is only gone when none is left. -->
        {#if hasAllRequests && (entry.member !== undefined || requests.length === 0)}
          <p class="text-sm text-muted-foreground">This request has been answered or withdrawn.</p>
        {:else}
          <Button href={resolve(`/(app)/notifications?${queryOf({ f: "requests" }, false)}`)} size="sm"
            >{entry.action}</Button
          >
        {/if}
      {/if}
    {/if}
    {#if entry.own}
      <p class="text-sm text-muted-foreground">
        This was asked for in this browser, so it can't be dismissed here. It goes after 30 days.
      </p>
    {:else}
      <form method="POST" autocomplete="off" action={asOpened(`?/dismiss&${returnQuery}`)}>
        <input type="hidden" name="id" value={entry.id} />
        <Button type="submit" variant="ghost" size="sm">Dismiss notification</Button>
      </form>
    {/if}
  </div>
{/snippet}

<!-- Leads to the question on their profile, which asks before it ends anything, with or without script. -->
{#snippet endFriendship(actor: string)}
  <a data-role="text-link" href="{resolve('/(app)/@[actor=actor]', { actor })}?confirm=unfriend">End the friendship</a>
{/snippet}

{#snippet requestDetail(request: NonNullable<typeof chosenRequest>)}
  {@const name = actorName(request)}
  {@const answered =
    form && "answered" in form && form.answered?.did === request.did && form.answered.request === request.request
      ? form.answered
      : null}
  {@render back()}
  <p class="font-mono text-xs tracking-wider text-muted-foreground uppercase">Friend request</p>
  <div class="mt-3 flex items-center gap-3">
    <MemberAvatar did={request.did} size={40} avatar={null} />
    <h2 id="notification-detail-title" class="text-xl font-medium [overflow-wrap:anywhere]">
      <span dir="auto">{name}</span><OfficialBadge did={request.did} size={20} />
      wants to be friends
    </h2>
  </div>
  <p class="mt-2 text-sm text-muted-foreground">
    {#if request.handle && hasName(request)}@{request.handle} ·{/if}
    <time datetime={request.createdAt} title={timeText(request.createdAt)}>{agoText(request.createdAt, now)}</time>
  </p>
  <a
    data-role="text-link"
    class="mt-3 inline-block text-sm"
    href={resolve("/(app)/@[actor=actor]", { actor: profilePath(request).slice(2) })}>View page →</a
  >
  <!-- Always on the page, so a change of its text is read out; a region inserted already filled often is not. -->
  <div role="status">
    {#if answered !== null && "friends" in answered}
      <p class="mt-4 font-medium">You are friends already</p>
      <p class="mt-1 text-sm text-muted-foreground">
        {STILL_FRIENDS}
        {@render endFriendship(profilePath(request).slice(2))}
      </p>
    {:else if answered !== null}
      <p class="mt-4 font-medium">{answered.approved ? "Request accepted" : "Request declined"}</p>
      <p class="mt-1 text-sm text-muted-foreground">
        {answered.approved
          ? `You and ${name} are now friends. You can each see public, follower and friend content.`
          : `${name} isn't told you declined.${answered.waiting ? ` ${STILL_TELLING}` : ""}`}
      </p>
    {/if}
  </div>
  {#if answered === null}
    <p class="mt-4 text-sm text-muted-foreground">
      Accepting lets you each see content shared with friends, plus public and follower content. Close-friend content
      stays separate.
    </p>
    {#if answerFailed}
      <p role="alert" class="mt-3 text-sm text-destructive">
        Couldn’t answer the request. {form?.error}
      </p>
    {/if}
    <!-- The answer stays in place: the status line reads it out, so the list is not reloaded under it. Refused because
    another request waits by now, or none, the page shows what does. -->
    <form
      method="POST"
      autocomplete="off"
      action={asOpened("?/answer")}
      class="mt-4 flex flex-wrap gap-2"
      use:enhance={({ formElement }) => {
        answering = true;
        const restore = holdFocus(formElement);
        return async ({ result, update }) => {
          // `navigate: false`: kit 3.2 would otherwise load the action's own URL, which has no `r`, and the request
          // and its answer would be replaced by "Select a notification".
          const changed = result.type === "failure" && result.data?.changed === true;
          await update({ refreshAll: changed, reset: false, navigate: false });
          await restore();
          answering = false;
        };
      }}
    >
      <input type="hidden" name="did" value={request.did} />
      <input type="hidden" name="kind" value={request.kind} />
      <input type="hidden" name="request" value={request.request} />
      <Button type="submit" name="answer" value="approve" aria-busy={answering}>Accept request</Button>
      <Button type="submit" name="answer" value="deny" variant="outline" aria-busy={answering}>Decline</Button>
    </form>
    <p class="mt-3 text-xs text-muted-foreground">Reading this request does not accept it.</p>
  {/if}
{/snippet}
