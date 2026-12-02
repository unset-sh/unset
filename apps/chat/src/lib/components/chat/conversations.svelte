<!--
  The conversation list and the open conversation. Requests come first, with the person's name; a Message link
  (`/dm/<did>`, `?with=<did>`, or the shell's open) opens the conversation already had with that person, or offers to
  send them a request, which makes the room only on that press. A member the door does not answer for reads the same
  as one who cannot be messaged, so the page never says whether someone has chat. On a narrow screen, and in the box,
  one of the two shows at a time.
-->
<script lang="ts">
  import type { Conversation as Item, ConversationId, Conversations } from "../../../core/conversations.ts";
  import type { DockLayout } from "../../../core/dock.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import Conversation from "./conversation.svelte";
  import PersonName from "./person-name.svelte";

  let {
    conversations,
    names,
    openWith,
    openAt,
    dock,
    layout,
    onOpened,
    onMinimise,
    onRestore,
    onClose,
  }: {
    conversations: Conversations;
    names: (chatId: string) => Promise<string | null>;
    /** A Message link's chat id, "not_found", "rate_limited", or null; `openAt` tells one press of the link from the next. */
    openWith: string | null;
    openAt: number;
    dock: boolean;
    layout: DockLayout;
    onOpened: (id: ConversationId | null) => void;
    onMinimise: () => void;
    onRestore: () => void;
    onClose: () => void;
  } = $props();

  let list: readonly Item[] = $state([]);
  let open: ConversationId | null = $state(null);
  /** The person a request would go to, while nothing is made yet. */
  let draft: string | null = $state(null);
  let starting = $state(false);
  let problem: string | null = $state(null);
  const requests = $derived(list.filter((c) => c.request));
  const talks = $derived(list.filter((c) => !c.request));
  const openItem = $derived(list.find((c) => c.id === open));

  $effect(() => conversations.watchList((next) => (list = next)));

  $effect(() => {
    void openAt;
    const chatId = openWith;
    if (chatId === null) return;
    if (chatId === "not_found") {
      problem = "This member cannot be messaged.";
      return;
    }
    if (chatId === "rate_limited") {
      problem = "Too many tries, wait a minute.";
      return;
    }
    void conversations.find(chatId).then((found) => {
      if (found === null) draft = chatId;
      else select(found);
    });
  });

  function select(id: ConversationId | null) {
    open = id;
    draft = null;
    problem = null;
    onOpened(id);
  }

  async function sendRequest() {
    if (draft === null || starting) return;
    starting = true;
    const started = await conversations.start(draft);
    starting = false;
    if (started === null) problem = "The request could not be sent. Try again in a moment.";
    else select(started);
  }
</script>

{#snippet controls()}
  {#if dock}
    {#if open !== null}
      <Button variant="ghost" size="sm" onclick={onMinimise}>Minimise</Button>
    {/if}
    <Button variant="ghost" size="sm" onclick={onClose}>Close</Button>
  {/if}
{/snippet}

{#if dock && layout === "minimised" && openItem !== undefined}
  <Button class="size-full" onclick={onRestore}>
    <PersonName {names} chatId={openItem.with} />
    {#if openItem.unread > 0}<span>({openItem.unread} new)</span>{/if}
  </Button>
{:else}
  <div class={["flex min-h-0 flex-1 gap-4", dock && "p-2"]}>
    <nav
      aria-labelledby="messages-heading"
      class={[
        "flex w-full flex-col gap-3 md:w-64 md:shrink-0",
        (open !== null || draft !== null) && (dock ? "hidden" : "max-md:hidden"),
      ]}
    >
      <header class="flex items-center gap-2">
        <h1 id="messages-heading" class="flex-1 text-lg font-medium">Messages</h1>
        {@render controls()}
      </header>
      {#if problem !== null && open === null}
        <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
      {/if}
      {#if list.length === 0}
        <p class="text-sm">No conversations yet. Use Message on someone's unset.sh profile to start one.</p>
      {/if}
      {#if requests.length > 0}
        <h2 class="text-sm font-medium">Requests</h2>
        <ul class="flex flex-col gap-1">
          {#each requests as item (item.id)}
            <li>
              <Button
                variant={item.id === open ? "secondary" : "ghost"}
                class="w-full justify-start"
                onclick={() => select(item.id)}
              >
                <PersonName {names} chatId={item.with} />
                <span class="ms-auto text-xs">wants to message you</span>
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if talks.length > 0}
        <h2 class="text-sm font-medium">Conversations</h2>
        <ul class="flex flex-col gap-1">
          {#each talks as item (item.id)}
            <li>
              <Button
                variant={item.id === open ? "secondary" : "ghost"}
                class="w-full justify-start"
                aria-current={item.id === open ? "true" : undefined}
                onclick={() => select(item.id)}
              >
                <PersonName {names} chatId={item.with} />
                {#if item.unread > 0}<span class="ms-auto text-xs">{item.unread} new</span>{/if}
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    </nav>

    {#if open !== null}
      {#key open}
        <Conversation {conversations} {names} id={open} onBack={() => select(null)} {controls} />
      {/key}
    {:else if draft !== null}
      <section aria-labelledby="draft-heading" class="flex flex-1 flex-col gap-4">
        <header class="flex items-center gap-2">
          <Button variant="ghost" size="sm" onclick={() => select(null)}>Back</Button>
          <h2 id="draft-heading" class="flex-1 font-medium"><PersonName {names} chatId={draft} /></h2>
          {@render controls()}
        </header>
        <p>Messages are end-to-end encrypted. Send a request first; you can write to each other once it is accepted.</p>
        {#if problem !== null}
          <Alert.Root><Alert.Description>{problem}</Alert.Description></Alert.Root>
        {/if}
        <Button class="self-start" disabled={starting} onclick={sendRequest}>
          {starting ? "Sending…" : "Send a request"}
        </Button>
      </section>
    {:else if !dock}
      <p class="hidden flex-1 items-center justify-center text-sm md:flex">Choose a conversation.</p>
    {/if}
  </div>
{/if}
