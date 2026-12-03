<!--
  One conversation. The invitee sees accept or decline before any text; the inviter sees that the request waits, and
  no composer, until both have joined, since the server takes no message before that (private chat design, fix 3).
  Text only; a message this browser cannot decrypt says so. When the other person's security key changed, nothing is
  sent until the member accepts it here: a server could have reset it to read what they send next. Only the messages scroll; the newest stays in view while
  the member is at the bottom. Message text is the sender's own: Svelte escapes it, and nothing renders markup.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { tick } from "svelte";
  import type { Composer, ConversationId, Conversations, ConversationView } from "../../../core/conversations.ts";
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
    onBack,
    controls,
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<string | null>;
    id: ConversationId;
    onBack: () => void;
    controls: Snippet;
  } = $props();

  let view: ConversationView | null = $state(null);
  let text = $state("");
  let sending = $state(false);
  let problem: string | null = $state(null);
  let scroller: HTMLElement | undefined = $state();
  let atBottom = true;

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

  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

  async function answer(accept: boolean) {
    const done = accept ? await conversations.accept(id) : await conversations.decline(id);
    if (!done) problem = "That did not go through. Try again in a moment.";
    else if (!accept) onBack();
  }

  async function acceptKey() {
    if (!(await conversations.acceptKey(id))) problem = "That did not go through. Try again in a moment.";
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (sending || text.trim() === "") return;
    sending = true;
    const sent = text;
    const delivered = await conversations.send(id, sent);
    sending = false;
    problem = delivered ? null : "Your message was not sent. Try again.";
    if (delivered && text === sent) text = "";
  }
</script>

<section aria-labelledby="conversation-heading" class="flex min-h-0 flex-1 flex-col gap-2">
  <header class="flex items-center gap-2">
    <Button variant="ghost" size="sm" onclick={onBack}>Back</Button>
    <h2 id="conversation-heading" class="flex-1 truncate font-medium">
      {#if view !== null}<PersonName {names} chatId={view.conversation.with} />{/if}
    </h2>
    {@render controls()}
  </header>

  {#if view === null}
    <p class="text-sm" aria-live="polite">Loading…</p>
  {:else if view.composer === "request"}
    {#await names(view.conversation.with) then name}
      <RequestCard name={name ?? "Unset member"} detail="Wants to message you.">
        {#snippet actions()}
          <Button size="sm" onclick={() => answer(true)}>Accept</Button>
          <Button size="sm" variant="outline" onclick={() => answer(false)}>Decline</Button>
        {/snippet}
      </RequestCard>
    {/await}
  {:else}
    <div bind:this={scroller} onscroll={scrolled} class="min-h-0 flex-1 overflow-y-auto">
      {#if view.hasOlder}
        <Button variant="ghost" size="sm" onclick={() => conversations.older(id)}>Load older messages</Button>
      {/if}
      <ol class="flex flex-col gap-2" aria-label="Messages">
        {#each view.messages as message (message.id)}
          <li class={["flex flex-col", message.mine ? "items-end" : "items-start"]}>
            <Bubble.Root variant={message.mine ? "default" : "secondary"} align={message.mine ? "end" : "start"}>
              <Bubble.Content>
                <span class="sr-only">{message.mine ? "You" : "Them"}:</span>
                {#if message.kind === "text"}
                  <p class="whitespace-pre-wrap">{message.text}</p>
                {:else}
                  <p><em>This message cannot be read in this browser.</em></p>
                {/if}
              </Bubble.Content>
            </Bubble.Root>
            <time class="text-xs" datetime={new Date(message.at).toISOString()}>{time.format(message.at)}</time>
          </li>
        {/each}
      </ol>
    </div>
    {#if view.composer === "key_changed"}
      <Alert.Root variant="destructive">
        <Alert.Title><PersonName {names} chatId={view.conversation.with} />'s security key changed.</Alert.Title>
        <Alert.Description>
          <p>If they didn't reset it, don't continue. Ask them another way first.</p>
          <Button variant="outline" size="sm" onclick={acceptKey}>They reset it, continue</Button>
        </Alert.Description>
      </Alert.Root>
    {:else if view.composer !== "on"}
      <p class="text-sm" aria-live="polite">
        {#if view.composer !== "waiting_for_encryption"}<PersonName {names} chatId={view.conversation.with} />{/if}
        {NOTES[view.composer]}
      </p>
    {:else}
      <form class="flex items-end gap-2" onsubmit={send}>
        <div class="flex flex-1 flex-col gap-1">
          <Label for="composer" class="sr-only">Message</Label>
          <Input id="composer" autocomplete="off" bind:value={text} maxlength={4000} />
        </div>
        <Button type="submit" disabled={sending}>Send</Button>
      </form>
    {/if}
  {/if}
  {#if problem !== null}
    <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
  {/if}
</section>
