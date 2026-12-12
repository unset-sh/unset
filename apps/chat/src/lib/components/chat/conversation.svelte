<!--
  One conversation's body, under the window's header. The invitee sees accept or decline with the request's one intro;
  the inviter sees their intro and that the request waits, with no composer until both have joined. A message this
  browser cannot decrypt says so, and a dismissible notice points to unset.sh's recovery settings.
  When the other person's security key changed, nothing is sent until the member accepts it here, since a server could
  have reset it; for a verified person the warning is stronger and only withdrawing the verification lets sending go on.
  A partner who reset their key in the last 30 days, having lost it, gets a notice until the member reviews it, in new
  chats and fresh browsers too, where the key change itself is not seen.
  A verification under way shows above the composer; the codes are compared outside this chat, whose server could be the
  one lying. Blocking and reporting show above the composer the same way. A report sends only what the member picks.
  Message text is the sender's own: Svelte escapes it, and nothing renders markup. Its http(s) addresses are links that
  open in a new tab with no referrer (core linkParts).
  Sending clears the composer at once and the message shows "Sending…", "Sent" or "Not sent." with Try again; the unsent
  text lives in `drafts`, which the list keeps per conversation. Files go through Attach or a drop, encrypted, and a
  picture goes without its metadata (attachment.svelte shows it).
  With someone the member blocked, it says so with Unblock on unset.sh and has no composer. Under each sent message: React
  (the eight quick reactions the server takes), Reply, and Delete on the member's own after a confirm.
-->
<script lang="ts">
  import type { SvelteMap } from "svelte/reactivity";
  import { tick } from "svelte";
  import {
    type Composer,
    type Message,
    QUICK_REACTIONS,
    type QuickReaction,
    type ConversationId,
    type Conversations,
    type ConversationView,
    dayLabel,
    linkParts,
    MESSAGE_MAX,
    REPORT_CONTEXT,
    REPORT_REASONS,
    type ReportReason,
    type Safety,
    type Partner,
    type SendFileOutcome,
  } from "../../../core/conversations.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Bubble from "@unset-sh/ui/components/ui/bubble/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import { RequestCard } from "@unset-sh/ui/components/request-card/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import AttachmentView from "./attachment.svelte";
  import PersonName from "./person-name.svelte";
  import { coarsePointer } from "../../pointer.ts";

  let {
    conversations,
    names,
    blocks,
    history = null,
    id,
    drafts,
    onDeclined,
    onBlocked,
    safety = $bindable(null),
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<Partner | null>;
    blocks: string | null;
    /** unset.sh's settings spot where an earlier recovery key unlocks older messages. */
    history?: string | null;
    id: ConversationId;
    drafts: SvelteMap<ConversationId, string>;
    onDeclined: () => void;
    onBlocked?: () => void;
    safety?: Safety | null;
  } = $props();

  let view = $state<ConversationView | null>(null);
  /** The member dismissed the locked-history notice; one mark per browser, naming no conversation. */
  const NOTICE = "unset-chat:locked-notice";
  let noticeDismissed = $state(readDismissed());
  function readDismissed(): boolean {
    try {
      return localStorage.getItem(NOTICE) !== null;
    } catch {
      return false;
    }
  }
  function dismissNotice() {
    noticeDismissed = true;
    try {
      localStorage.setItem(NOTICE, "1");
    } catch {
      // Without storage it stays dismissed until this page closes.
    }
  }
  const lockedHistory = $derived(view?.messages.some((m) => m.kind === "unreadable") ?? false);
  let problem: string | null = $state(null);
  let scroller: HTMLElement | undefined = $state();
  let atBottom = true;
  const now = Date.now();

  $effect(() => conversations.watch(id, (next) => (view = next)));

  $effect(() => {
    void view?.messages.length;
    if (scroller === undefined || !atBottom) return;
    void tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
  });

  function scrolled() {
    if (scroller !== undefined) atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
  }

  const NOTES: Partial<Record<Composer, string>> = {
    waiting: "is still to accept your request. You can write to each other once they do.",
    they_left: "is no longer in this conversation.",
    waiting_for_encryption: "Turning on encryption for this conversation…",
  };

  const last = $derived(view?.messages.at(-1));
  const draft = $derived(drafts.get(id) ?? "");
  const tooLong = $derived(draft.length > MESSAGE_MAX);
  const days = $derived(view?.messages.map((message) => dayLabel(message.at, now)) ?? []);
  /** What a screen reader hears as the newest message of this member's goes, is sent, or fails. */
  const delivery = $derived(
    last?.mine !== true ? "" : { sending: "Sending…", sent: "Sent", failed: "Not sent." }[last.delivery],
  );

  async function answer(accept: boolean) {
    const done = accept ? await conversations.accept(id) : await conversations.decline(id);
    if (!done)
      problem = accept
        ? "The request could not be accepted. Try again in a moment."
        : "The request could not be declined. Try again in a moment.";
    else if (!accept) onDeclined();
  }

  async function acceptKey() {
    if (!(await conversations.acceptKey(id))) problem = "Their new key could not be accepted. Try again in a moment.";
    else if (resetAt !== undefined) await reviewReset();
  }

  const partnerId = $derived(view?.conversation.with);
  let partner = $state<Partner | null>(null);
  $effect(() => {
    const chatId = partnerId;
    partner = null;
    reviewedHere = false;
    if (chatId === undefined) return;
    let current = true;
    void names(chatId).then((found) => {
      if (current) partner = found;
    });
    return () => {
      current = false;
    };
  });
  const resetAt = $derived(partner?.keyResetAt);
  let reviewedHere = $state(false);
  const resetShown = $derived(
    resetAt !== undefined &&
      partnerId !== undefined &&
      !reviewedHere &&
      view?.composer !== "key_changed" &&
      view?.composer !== "verified_changed" &&
      !conversations.resetReviewed(partnerId, resetAt),
  );
  async function reviewReset() {
    if (resetAt === undefined || partnerId === undefined) return;
    reviewedHere = true;
    if (!(await conversations.reviewReset(partnerId, resetAt))) {
      reviewedHere = false;
      problem = "That could not be saved. Try again in a moment.";
    }
  }

  async function verify(step: () => Promise<boolean>) {
    if (!(await step())) problem = "Verification did not work. Try again, or cancel and start it again.";
  }

  async function withdraw() {
    if (!(await conversations.withdrawVerification(id)))
      problem = "The verification could not be cancelled. Try again in a moment.";
  }

  /** The message whose reactions are open, the one being answered, and the one the member is asked to delete. */
  let picking: string | null = $state(null);
  let replying: string | null = $state(null);
  let deleting: string | null = $state(null);
  const byId = $derived(new Map(view?.messages.map((message) => [message.id, message])));
  const replied = $derived(replying === null ? undefined : byId.get(replying));

  /** Closes the reaction picker that `inside` is in, and puts focus back on its React button. */
  function closePicker(inside: Element) {
    picking = null;
    inside.closest("[data-picker]")?.querySelector("button")?.focus();
  }

  async function react(messageId: string, key: QuickReaction) {
    if (!(await conversations.react(id, messageId, key)))
      problem = "Your reaction could not be added. Try again in a moment.";
  }

  async function remove(messageId: string) {
    deleting = null;
    const done = await conversations.remove(id, messageId);
    if (!done) problem = "The message could not be deleted. Try again in a moment.";
    await tick();
    // Deleted, the message has no Delete action left, so focus goes to the message itself.
    document.getElementById(done ? `message-${messageId}` : `delete-action-${messageId}`)?.focus();
  }

  function cancelDelete(messageId: string) {
    deleting = null;
    document.getElementById(`delete-action-${messageId}`)?.focus();
  }

  function reply(messageId: string) {
    replying = messageId;
    document.getElementById("composer")?.focus();
  }

  function showOriginal(messageId: string) {
    const original = document.getElementById(`message-${messageId}`);
    original?.scrollIntoView({ block: "center" });
    original?.focus();
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const text = drafts.get(id) ?? "";
    if (text.trim() === "" || text.length > MESSAGE_MAX) return;
    drafts.delete(id);
    atBottom = true;
    const started = await conversations.send(id, text, replying ?? undefined);
    if (started) replying = null;
    problem = started ? null : "Your message was not sent. Try again.";
    // Nothing went out: the text goes back to the composer, unless the member has started another.
    if (!started && !drafts.has(id)) drafts.set(id, text);
  }

  const FILE_PROBLEMS: Record<Exclude<SendFileOutcome, "started">, string> = {
    too_large: "That file is over 25 MB. Send one up to 25 MB.",
    picture_refused:
      "That picture can't be sent: its details, like where it was taken, couldn't be removed. Moving pictures can't be sent yet.",
    location_risk: "This file type can carry your location. Convert it to JPEG or PNG first.",
    failed: "Your file was not sent. Try again.",
  };
  let picker: HTMLInputElement | undefined = $state();

  async function sendFiles(files: FileList | null | undefined) {
    if (files == null || files.length === 0) return;
    atBottom = true;
    problem = null;
    for (const file of files) {
      const outcome = await conversations.sendFile(id, file);
      if (outcome !== "started") problem = `${file.name}: ${FILE_PROBLEMS[outcome]}`;
    }
  }

  /** A file dropped on the conversation goes as Attach sends it, only while the composer is on. */
  function dragOver(event: DragEvent) {
    if (view?.composer === "on" && event.dataTransfer?.types.includes("Files")) event.preventDefault();
  }
  function drop(event: DragEvent) {
    if (view?.composer !== "on") return;
    event.preventDefault();
    void sendFiles(event.dataTransfer?.files);
  }

  async function retry(messageId: string) {
    problem = (await conversations.retry(id, messageId)) ? null : "Your message was not sent. Try again.";
  }

  let reason: ReportReason | undefined = $state();
  let earlier = $state(0);
  let busy = $state(false);

  async function block() {
    busy = true;
    const done = await conversations.block(id);
    busy = false;
    if (!done) problem = "They weren't blocked. Try again in a moment.";
    else {
      safety = null;
      onBlocked?.();
      onDeclined();
    }
  }

  async function report(event: SubmitEvent) {
    event.preventDefault();
    if (safety?.kind !== "report" || reason === undefined) return;
    busy = true;
    const outcome = await conversations.report(id, reason, safety.messageId, earlier);
    busy = false;
    if (outcome === "reported") {
      problem = null;
      safety = { kind: "reported" };
    } else
      problem =
        outcome === "rate_limited"
          ? "Too many reports, wait a minute."
          : "The report did not go through. Try again in a moment.";
  }

  const action =
    "h-auto min-h-6 min-w-6 p-0 text-xs text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11";

  /** How close to the limit the counter shows. */
  const COUNT_FROM = 500;
  /** A touch screen shows its keyboard for a focused field, so the composer is focused for a keyboard or mouse only. */
  const focusOnMount = (node: HTMLElement) => {
    if (!coarsePointer()) node.focus();
  };

  /** Enter sends and Shift+Enter starts a new line, as in most chat apps; an IME's Enter only ends its composition. */
  function sendOnEnter(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
</script>

{#snippet resetNotice(chatId: string, at: number)}
  <Alert.Root class="mb-3" role="region" aria-label="Recovery key changed">
    <Icon name="private" size={16} />
    <Alert.Title>
      <PersonName {names} {chatId} /> reset their recovery key on
      {new Date(at).toLocaleDateString("en", { dateStyle: "medium" })}.
    </Alert.Title>
    <Alert.Description>
      <p>
        It may not be them. Someone else could be using their account. Before you share anything private, check with
        them another way, like a call or in person.
      </p>
      <Button variant="outline" size="sm" onclick={reviewReset}>I've reviewed this</Button>
    </Alert.Description>
  </Alert.Root>
{/snippet}

{#snippet quote(original: Message)}
  <span class="font-medium"
    >{#if original.mine}You{:else}<PersonName {names} chatId={view?.conversation.with ?? ""} />{/if}</span
  >
  <span class="line-clamp-2 wrap-anywhere"
    >{original.kind === "text"
      ? original.text
      : original.kind === "file"
        ? original.name
        : original.kind === "deleted"
          ? "Message deleted"
          : "A message that cannot be read in this browser"}</span
  >
{/snippet}

{#if view === null}
  <p class="flex-1 p-4 text-sm" aria-live="polite">Loading…</p>
{:else if view.composer === "request"}
  <div class="p-4">
    {#await names(view.conversation.with) then partner}
      <RequestCard
        name={partner?.name ?? "unset member"}
        detail={[
          ...(partner?.handle === undefined ? [] : [`@${partner.handle}`]),
          ...(partner?.official ? ["Official unset account"] : []),
          ...(partner?.newMember ? ["New member"] : []),
          "Wants to message you.",
        ].join(" · ")}
      >
        {#snippet actions()}
          <Button size="sm" onclick={() => answer(true)}>Accept</Button>
          <Button size="sm" variant="outline" onclick={() => answer(false)}>Decline</Button>
        {/snippet}
      </RequestCard>
    {/await}
    {#if resetShown && resetAt !== undefined}<div class="mt-3">
        {@render resetNotice(view.conversation.with, resetAt)}
      </div>{/if}
    {#if view.intro !== null}
      <figure class="mt-3 flex flex-col gap-1">
        <figcaption class="text-xs text-muted-foreground">Their message</figcaption>
        <blockquote class="rounded-lg bg-muted p-3 text-sm wrap-anywhere whitespace-pre-wrap">
          {view.intro}
        </blockquote>
      </figure>
    {/if}
  </div>
{:else}
  <div
    bind:this={scroller}
    onscroll={scrolled}
    ondragover={dragOver}
    ondrop={drop}
    role="presentation"
    class="min-h-0 flex-1 overflow-y-auto p-4"
  >
    {#if lockedHistory && !noticeDismissed}
      <Alert.Root class="mb-3" role="region" aria-label="Locked messages">
        <Icon name="private" size={16} />
        <Alert.Title>Some messages are locked</Alert.Title>
        <Alert.Description>
          <p>
            They were sent before your recovery key changed. Your previous recovery key unlocks them.
            {#if history !== null}<a class="underline" href={history} target="_blank" rel="noopener"
                >Unlock older messages</a
              >{/if}
          </p>
        </Alert.Description>
        <Alert.Action>
          <Button variant="ghost" size="icon-sm" onclick={dismissNotice}>
            <Icon name="close" size={16} label="Dismiss" />
          </Button>
        </Alert.Action>
      </Alert.Root>
    {/if}
    {#if view.hasOlder}
      <Button variant="ghost" size="sm" class="mb-3 self-center" onclick={() => conversations.older(id)}>
        Load older messages
      </Button>
    {/if}
    <ol class="flex flex-col gap-3" aria-label="Messages">
      {#each view.messages as message, index (message.id)}
        {#if days[index] !== days[index - 1]}
          <li class="text-center text-xs text-muted-foreground">{days[index]}</li>
        {/if}
        <li
          id="message-{message.id}"
          tabindex="-1"
          class={[
            "flex flex-col gap-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
            message.mine ? "items-end" : "items-start",
          ]}
        >
          <Bubble.Root variant={message.mine ? "default" : "secondary"} align={message.mine ? "end" : "start"}>
            <Bubble.Content class="max-w-65 text-sm">
              <span class="sr-only">{message.mine ? "You" : "Them"}:</span>
              {#if message.replyTo !== null}
                {@const original = byId.get(message.replyTo)}
                {#if original === undefined}
                  <p class="mb-1 border-l-2 border-current/50 pl-2 text-xs">Reply to an earlier message</p>
                {:else}
                  <button
                    type="button"
                    class="mb-1 block w-full rounded-sm border-l-2 border-current/50 pl-2 text-start text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    onclick={() => showOriginal(original.id)}
                  >
                    <span class="sr-only">Reply to </span>{@render quote(original)}
                  </button>
                {/if}
              {/if}
              {#if message.kind === "text"}
                <p class="wrap-anywhere whitespace-pre-wrap">
                  {#each linkParts(message.text) as part, index (index)}{#if part.href === null}{part.text}{:else}<a
                        class="underline"
                        href={part.href}
                        target="_blank"
                        rel="noopener noreferrer nofollow">{part.text}</a
                      >{/if}{/each}
                </p>
              {:else if message.kind === "file"}
                <AttachmentView {conversations} {id} messageId={message.id} file={message} />
              {:else if message.kind === "deleted"}
                <p><em>Message deleted</em></p>
              {:else}
                <p><em>This message cannot be read in this browser.</em></p>
              {/if}
            </Bubble.Content>
          </Bubble.Root>
          {#if message.reactions.length > 0}
            <ul class="flex flex-wrap gap-1" aria-label="Reactions">
              {#each message.reactions as reaction (reaction.key)}
                <li>
                  <Button
                    variant={reaction.mine ? "secondary" : "outline"}
                    size="sm"
                    class="h-auto gap-1 rounded-full px-2 py-0.5 text-xs"
                    aria-pressed={reaction.mine}
                    disabled={view.composer !== "on"}
                    onclick={() => react(message.id, reaction.key)}
                  >
                    <span aria-hidden="true">{reaction.key}</span>
                    <span class="sr-only">{QUICK_REACTIONS[reaction.key]}:</span>
                    {reaction.others.length + (reaction.mine ? 1 : 0)}
                    <span class="text-muted-foreground"
                      >{#if reaction.mine}You{/if}{#each reaction.others as other, index (other)}{#if reaction.mine || index > 0},
                        {/if}<PersonName {names} chatId={other} />{/each}</span
                    >
                  </Button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if message.mine && message.delivery === "failed"}
            <p class="flex w-full items-center gap-2 text-xs text-muted-foreground">
              <span class="flex-1">Not sent.</span>
              <Button variant="link" size="sm" class="h-auto p-0 text-sm" onclick={() => retry(message.id)}>
                Try again
              </Button>
            </p>
          {:else if message.mine && message.delivery === "sending"}
            <p class="text-xs text-muted-foreground">Sending…</p>
          {:else}
            {#if message.mine && message === last}
              <p class="text-xs text-muted-foreground">Sent</p>
            {/if}
            <div class="flex flex-wrap items-center gap-3">
              {#if view.composer === "on" && message.kind !== "deleted"}
                <!-- A plain disclosure: ui's dropdown menu sets inline styles, which this page's rules refuse. -->
                <div
                  class="relative"
                  data-picker
                  onkeydown={(event) => event.key === "Escape" && closePicker(event.currentTarget)}
                  onfocusout={(event) => {
                    // Only when focus lands elsewhere: a click that focuses nothing (Safari's buttons) must still pick.
                    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget))
                      picking = null;
                  }}
                  role="presentation"
                >
                  <Button
                    variant="link"
                    size="sm"
                    class={action}
                    aria-expanded={picking === message.id}
                    aria-controls="reactions-{message.id}"
                    onclick={() => (picking = picking === message.id ? null : message.id)}
                  >
                    React<span class="sr-only"> to this message</span>
                  </Button>
                  {#if picking === message.id}
                    <div
                      id="reactions-{message.id}"
                      class={[
                        "absolute bottom-full z-30 mb-1 grid w-max grid-cols-4 gap-1 rounded-md border bg-popover p-1 text-popover-foreground shadow-md",
                        message.mine ? "right-0" : "left-0",
                      ]}
                    >
                      {#each Object.entries(QUICK_REACTIONS) as [key, name] (key)}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          class="text-lg pointer-coarse:size-12"
                          aria-label={name}
                          aria-pressed={message.reactions.some((r) => r.key === key && r.mine)}
                          onclick={(event: MouseEvent) => {
                            closePicker(event.currentTarget as Element);
                            void react(message.id, key as QuickReaction);
                          }}
                        >
                          {key}
                        </Button>
                      {/each}
                    </div>
                  {/if}
                </div>
                <Button variant="link" size="sm" class={action} onclick={() => reply(message.id)}>
                  Reply<span class="sr-only"> to this message</span>
                </Button>
                {#if message.mine}
                  <Button
                    variant="link"
                    size="sm"
                    class={action}
                    id="delete-action-{message.id}"
                    onclick={() => (deleting = message.id)}
                  >
                    Delete<span class="sr-only"> this message</span>
                  </Button>
                {/if}
              {/if}
              {#if !message.mine && (message.kind === "text" || message.kind === "file")}
                <Button
                  variant="link"
                  size="sm"
                  class={action}
                  onclick={() => (safety = { kind: "report", messageId: message.id })}
                >
                  Report<span class="sr-only"> this message</span>
                </Button>
              {/if}
            </div>
            {#if deleting === message.id}
              <div
                role="group"
                aria-labelledby="delete-{message.id}"
                class="flex flex-col gap-2 rounded-md border p-2 text-xs"
              >
                <p id="delete-{message.id}">Delete this message for both of you? They may have read it already.</p>
                <div class="flex gap-2">
                  <Button size="sm" variant="destructive" onclick={() => remove(message.id)}>Delete</Button>
                  <!-- Focus starts on the safe choice, so a repeated Enter does not delete for both people. -->
                  <Button size="sm" variant="outline" onclick={() => cancelDelete(message.id)} {@attach focusOnMount}
                    >Cancel</Button
                  >
                </div>
              </div>
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
  </div>
  <p class="sr-only" aria-live="polite">{delivery}</p>
  {#if view.verification !== null}
    {@const verification = view.verification}
    <section aria-labelledby="verification-title" class="m-3 flex flex-col gap-3 rounded-md border p-3 text-sm">
      {#if verification.kind === "incoming"}
        <h3 id="verification-title" class="font-medium">
          <PersonName {names} chatId={view.conversation.with} /> wants to verify you
        </h3>
        <p>
          You'll both see the same emoji. Compare them over a call, in person or in another app you both use, not in
          this chat.
        </p>
        <div class="flex gap-2">
          <Button size="sm" onclick={() => verify(verification.accept)}>Verify</Button>
          <Button size="sm" variant="outline" onclick={verification.decline}>Not now</Button>
        </div>
      {:else if verification.kind === "waiting"}
        <h3 id="verification-title" class="font-medium" aria-live="polite">
          Waiting for <PersonName {names} chatId={view.conversation.with} />…
        </h3>
        <p>Once they accept, you'll both see the same emoji to compare over a call, in person or another app.</p>
        <Button size="sm" variant="outline" class="self-start" onclick={verification.cancel}>Cancel</Button>
      {:else if verification.kind === "compare"}
        <h3 id="verification-title" class="font-medium">
          Compare with <PersonName {names} chatId={view.conversation.with} />
        </h3>
        <p>
          Check they see the same, in the same order, over a call, in person or another app. Don't compare in this chat.
        </p>
        {#if verification.emoji !== null}
          <ol class="grid grid-cols-4 gap-2" aria-label="Emoji to compare">
            {#each verification.emoji as emoji, index (index)}
              <li class="flex flex-col items-center gap-1 text-center text-xs">
                <span class="text-2xl" aria-hidden="true">{emoji.symbol}</span>{emoji.name}
              </li>
            {/each}
          </ol>
        {/if}
        {#if verification.decimal !== null}
          <p>Or the numbers: <span class="font-medium tabular-nums">{verification.decimal.join(" ")}</span></p>
        {/if}
        <div class="flex gap-2">
          <Button size="sm" onclick={() => verify(verification.match)}>They match</Button>
          <Button size="sm" variant="outline" onclick={verification.mismatch}>They don't match</Button>
        </div>
      {:else if verification.kind === "confirmed"}
        <h3 id="verification-title" class="font-medium" aria-live="polite">
          Waiting for <PersonName {names} chatId={view.conversation.with} /> to confirm…
        </h3>
        <Button size="sm" variant="outline" class="self-start" onclick={verification.cancel}>Cancel</Button>
      {:else if verification.kind === "done"}
        <h3 id="verification-title" class="font-medium" aria-live="polite">
          <PersonName {names} chatId={view.conversation.with} /> is verified
        </h3>
        <p>If their identity changes, you'll be warned before anything is sent.</p>
        <Button size="sm" variant="outline" class="self-start" onclick={verification.dismiss}>Done</Button>
      {:else}
        <h3 id="verification-title" class="font-medium" aria-live="polite">
          {verification.mismatch ? "The emoji didn't match" : "Verification stopped"}
        </h3>
        {#if verification.mismatch}
          <p>
            Someone may be between you. Don't share anything sensitive until you check with
            <PersonName {names} chatId={view.conversation.with} /> another way.
          </p>
        {/if}
        <Button size="sm" variant="outline" class="self-start" onclick={verification.dismiss}>Done</Button>
      {/if}
    </section>
  {/if}
  {#if resetShown && resetAt !== undefined}<div class="mx-3 mt-3">
      {@render resetNotice(view.conversation.with, resetAt)}
    </div>{/if}
  {#if view.composer === "verified_changed"}
    <Alert.Root variant="destructive" class="m-3 w-auto">
      <Alert.Title
        ><PersonName {names} chatId={view.conversation.with} />'s identity changed since you verified them.</Alert.Title
      >
      <Alert.Description>
        <p>
          Nothing you write is sent until you decide. Someone else may be using their account, or they reset their chat
          key. Ask them over a call, in person or another app first.
        </p>
        <p>If they reset it, withdraw your verification. You can verify them again after.</p>
        <Button variant="outline" size="sm" onclick={withdraw}>Withdraw verification</Button>
      </Alert.Description>
    </Alert.Root>
  {:else if view.composer === "key_changed"}
    <Alert.Root variant="destructive" class="m-3 w-auto">
      <Alert.Title><PersonName {names} chatId={view.conversation.with} />'s recovery key changed.</Alert.Title>
      <Alert.Description>
        <p>
          It may not be them. Nothing you write is sent until you decide. If they didn't reset it, don't continue: ask
          them another way first.
        </p>
        <Button variant="outline" size="sm" onclick={acceptKey}>They reset it, continue</Button>
      </Alert.Description>
    </Alert.Root>
  {:else if view.composer === "blocked"}
    <p class="border-t p-4 text-sm" aria-live="polite">
      You blocked <PersonName {names} chatId={view.conversation.with} />. You can't message each other.
      {#if blocks !== null}<a class="underline" href={blocks} target="_blank" rel="noopener">Unblock</a>{/if}
    </p>
  {:else if view.composer !== "on"}
    <p class="border-t p-4 text-sm" aria-live="polite">
      {#if view.composer !== "waiting_for_encryption"}<PersonName {names} chatId={view.conversation.with} />{/if}
      {NOTES[view.composer]}
    </p>
  {:else}
    <form
      class="flex shrink-0 flex-wrap items-end gap-2 border-t bg-card px-3 py-4"
      onsubmit={send}
      ondragover={dragOver}
      ondrop={drop}
    >
      {#if replying !== null}
        <div class="flex basis-full items-start gap-2 border-l-2 pl-2 text-xs text-muted-foreground">
          <p class="min-w-0 flex-1">
            Replying to {#if replied === undefined}an earlier message{:else}{@render quote(replied)}{/if}
          </p>
          <Button variant="ghost" size="icon-sm" class="pointer-coarse:size-12" onclick={() => (replying = null)}>
            <Icon name="close" size={16} label="Cancel reply" />
          </Button>
        </div>
      {/if}
      <input
        bind:this={picker}
        type="file"
        multiple
        hidden
        onchange={(event) => {
          void sendFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <Button
        variant="ghost"
        size="icon"
        class="size-11 shrink-0 pointer-coarse:size-12"
        onclick={() => picker?.click()}
      >
        <Icon name="tabler:paperclip" size={20} label="Attach a file" />
      </Button>
      <Label for="composer" class="sr-only">Message</Label>
      <Textarea
        id="composer"
        class="max-h-40 min-h-11 flex-1 resize-none"
        rows={1}
        autocomplete="off"
        placeholder="Write a message…"
        onkeydown={sendOnEnter}
        aria-describedby="composer-count"
        aria-invalid={tooLong}
        bind:value={() => drafts.get(id) ?? "", (text: string) => drafts.set(id, text)}
        {@attach focusOnMount}
      />
      <Button
        type="submit"
        variant="outline"
        size="icon"
        class="size-11 shrink-0 pointer-coarse:size-12"
        disabled={draft.trim() === "" || tooLong}
      >
        <Icon name="tabler:send" size={20} label="Send" />
      </Button>
      <p
        id="composer-count"
        class={["basis-full text-end text-xs empty:hidden", tooLong ? "text-destructive" : "text-muted-foreground"]}
        aria-live="polite"
      >
        {#if tooLong}
          {draft.length.toLocaleString("en")} of {MESSAGE_MAX.toLocaleString("en")} characters. Shorten it to send.
        {:else if draft.length > MESSAGE_MAX - COUNT_FROM}
          {draft.length.toLocaleString("en")}/{MESSAGE_MAX.toLocaleString("en")}
        {/if}
      </p>
    </form>
  {/if}
{/if}
{#if view !== null && safety !== null}
  {@const other = view.conversation.with}
  <section aria-labelledby="safety-title" class="m-3 flex flex-col gap-3 rounded-md border p-3 text-sm">
    {#if safety.kind === "block"}
      <h3 id="safety-title" class="font-medium">Block <PersonName {names} chatId={other} />?</h3>
      <p>
        They can't send you requests, and you leave this conversation. They're blocked across unset, as from their
        profile. They aren't told.
      </p>
      <div class="flex gap-2">
        <Button size="sm" variant="destructive" disabled={busy} onclick={block}>Block</Button>
        <Button size="sm" variant="outline" onclick={() => (safety = null)}>Cancel</Button>
      </div>
    {:else if safety.kind === "report"}
      <form class="flex flex-col gap-3" onsubmit={report}>
        <h3 id="safety-title" class="font-medium">
          {#if safety.messageId === null}Report <PersonName {names} chatId={other} />{:else}Report this message{/if}
        </h3>
        <p>
          unset's moderators review every report. <PersonName {names} chatId={other} /> isn't told who reported them.
        </p>
        {#if safety.messageId !== null}
          <p>
            Your browser sends the message's text, and any earlier messages you add, to the moderators. The server can't
            read your messages, so it can't check them.
          </p>
        {/if}
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 font-medium">What's wrong?</legend>
          {#each Object.entries(REPORT_REASONS) as [value, label] (value)}
            <label class="flex items-center gap-2">
              <input type="radio" name="reason" {value} required bind:group={reason} class="size-4 accent-primary" />
              {label}
            </label>
          {/each}
        </fieldset>
        {#if safety.messageId !== null}
          <Label for="report-earlier">Earlier messages to include</Label>
          <select id="report-earlier" bind:value={earlier} class="h-9 rounded-md border bg-background px-2">
            {#each Array.from({ length: REPORT_CONTEXT + 1 }, (_, n) => n) as n (n)}
              <option value={n}>{n === 0 ? "None" : n}</option>
            {/each}
          </select>
        {/if}
        <div class="flex gap-2">
          <Button type="submit" size="sm" disabled={busy}>Send report</Button>
          <Button type="button" size="sm" variant="outline" onclick={() => (safety = null)}>Cancel</Button>
        </div>
      </form>
    {:else}
      <h3 id="safety-title" class="font-medium" aria-live="polite">Report sent</h3>
      <p>Thanks. unset's moderators will review it.</p>
      <div class="flex gap-2">
        <Button size="sm" variant="outline" onclick={() => (safety = { kind: "block" })}>
          Also block <PersonName {names} chatId={other} />
        </Button>
        <Button size="sm" variant="ghost" onclick={() => (safety = null)}>Done</Button>
      </div>
    {/if}
  </section>
{/if}
{#if problem !== null}
  <Alert.Root class="m-3 w-auto"><Alert.Description>{problem}</Alert.Description></Alert.Root>
{/if}
