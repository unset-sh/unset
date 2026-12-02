<!--
  One conversation's body, under the window's header (dock-window.svelte). The invitee sees accept or decline before
  any text; the inviter sees that the request waits, and no composer, until both have joined, since the server takes no
  message before that (private chat design, fix 3). Text only; a message this browser cannot decrypt says so. When the
  other person's security key changed, nothing is sent until the member accepts it here: a server could have reset it
  to read what they send next. Only the messages scroll; the newest stays in view while the member is at the bottom.
  Message text is the sender's own: Svelte escapes it, and nothing renders markup.
  Sending clears the composer at once: the message shows "Sending…", then "Sent" while it is the newest, or "Not
  sent." with Try again (Figma desktop_sending, desktop_sent, desktop_failed). The unsent text lives in `drafts`, which
  the list keeps per conversation, so it outlasts a switch, a minimise and the menu.
-->
<script lang="ts">
  import type { SvelteMap } from "svelte/reactivity";
  import { tick } from "svelte";
  import {
    type Composer,
    type ConversationId,
    type Conversations,
    type ConversationView,
    dayLabel,
  } from "../../../core/conversations.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Bubble from "@unset-sh/ui/components/ui/bubble/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";
  import { RequestCard } from "@unset-sh/ui/components/request-card/index.js";
  import PersonName from "./person-name.svelte";

  let {
    conversations,
    names,
    id,
    drafts,
    onDeclined,
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<string | null>;
    id: ConversationId;
    drafts: SvelteMap<ConversationId, string>;
    onDeclined: () => void;
  } = $props();

  let view = $state<ConversationView | null>(null);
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
  const days = $derived(view?.messages.map((message) => dayLabel(message.at, now)) ?? []);
  /** What a screen reader hears as the newest message of this member's goes, is sent, or fails. */
  const delivery = $derived(
    last?.mine !== true ? "" : { sending: "Sending…", sent: "Sent", failed: "Not sent." }[last.delivery],
  );

  async function answer(accept: boolean) {
    const done = accept ? await conversations.accept(id) : await conversations.decline(id);
    if (!done) problem = "That did not go through. Try again in a moment.";
    else if (!accept) onDeclined();
  }

  async function acceptKey() {
    if (!(await conversations.acceptKey(id))) problem = "That did not go through. Try again in a moment.";
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const text = drafts.get(id) ?? "";
    if (text.trim() === "") return;
    drafts.delete(id);
    atBottom = true;
    const started = await conversations.send(id, text);
    problem = started ? null : "Your message was not sent. Try again.";
    // Nothing went out: the text goes back to the composer, unless the member has started another.
    if (!started && !drafts.has(id)) drafts.set(id, text);
  }

  async function retry(messageId: string) {
    problem = (await conversations.retry(id, messageId)) ? null : "Your message was not sent. Try again.";
  }

  const focusOnMount = (node: HTMLElement) => node.focus();
</script>

{#if view === null}
  <p class="flex-1 p-4 text-sm" aria-live="polite">Loading…</p>
{:else if view.composer === "request"}
  <div class="p-4">
    {#await names(view.conversation.with) then name}
      <RequestCard name={name ?? "Unset member"} detail="Wants to message you.">
        {#snippet actions()}
          <Button size="sm" onclick={() => answer(true)}>Accept</Button>
          <Button size="sm" variant="outline" onclick={() => answer(false)}>Decline</Button>
        {/snippet}
      </RequestCard>
    {/await}
  </div>
{:else}
  <div bind:this={scroller} onscroll={scrolled} class="min-h-0 flex-1 overflow-y-auto p-4">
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
        <li class={["flex flex-col gap-1", message.mine ? "items-end" : "items-start"]}>
          <Bubble.Root variant={message.mine ? "default" : "secondary"} align={message.mine ? "end" : "start"}>
            <Bubble.Content class="max-w-65 text-sm">
              <span class="sr-only">{message.mine ? "You" : "Them"}:</span>
              {#if message.kind === "text"}
                <p class="whitespace-pre-wrap">{message.text}</p>
              {:else}
                <p><em>This message cannot be read in this browser.</em></p>
              {/if}
            </Bubble.Content>
          </Bubble.Root>
          {#if message.mine && message.delivery === "failed"}
            <p class="flex w-full items-center gap-2 text-xs text-muted-foreground">
              <span class="flex-1">Not sent.</span>
              <Button variant="link" size="sm" class="h-auto p-0 text-sm" onclick={() => retry(message.id)}>
                Try again
              </Button>
            </p>
          {:else if message.mine && message.delivery === "sending"}
            <p class="text-xs text-muted-foreground">Sending…</p>
          {:else if message.mine && message === last}
            <p class="text-xs text-muted-foreground">Sent</p>
          {/if}
        </li>
      {/each}
    </ol>
  </div>
  <p class="sr-only" aria-live="polite">{delivery}</p>
  {#if view.composer === "key_changed"}
    <Alert.Root variant="destructive" class="m-3 w-auto">
      <Alert.Title><PersonName {names} chatId={view.conversation.with} />'s security key changed.</Alert.Title>
      <Alert.Description>
        <p>If they didn't reset it, don't continue. Ask them another way first.</p>
        <Button variant="outline" size="sm" onclick={acceptKey}>They reset it, continue</Button>
      </Alert.Description>
    </Alert.Root>
  {:else if view.composer !== "on"}
    <p class="border-t p-4 text-sm" aria-live="polite">
      {#if view.composer !== "waiting_for_encryption"}<PersonName {names} chatId={view.conversation.with} />{/if}
      {NOTES[view.composer]}
    </p>
  {:else}
    <form class="flex shrink-0 items-center gap-2 border-t bg-card px-3 py-4" onsubmit={send}>
      <Label for="composer" class="sr-only">Message</Label>
      <Input
        id="composer"
        class="h-11 flex-1"
        autocomplete="off"
        placeholder="Write a message…"
        maxlength={4000}
        bind:value={() => drafts.get(id) ?? "", (text: string) => drafts.set(id, text)}
        {@attach focusOnMount}
      />
      <Button
        type="submit"
        variant="outline"
        size="icon"
        class="size-11 shrink-0 pointer-coarse:size-12"
        disabled={(drafts.get(id) ?? "").trim() === ""}
      >
        <Icon name="tabler:send" size={20} label="Send" />
      </Button>
    </form>
  {/if}
{/if}
{#if problem !== null}
  <Alert.Root class="m-3 w-auto"><Alert.Description>{problem}</Alert.Description></Alert.Root>
{/if}
