<!--
  The chat page (old ADR 0099): one card for where the page stands, then the conversations. A new account saves its
  recovery key before anything else (old ADRs 0095 and 0100): the first card shows the key to save or download; the
  second hides it and asks for its last characters, and only then is the vault written. A browser that is not
  cross-signed is locked: it shows the unlock and no messages (private chat design, fix 1). The key fields follow
  Chromium's documented form shape so a password manager can offer to save and fill them (unverified).
  In the box framed on unset.sh (`/?dock`, old ADR 0115) the same states show inside the frame, and the box tells the
  shell what it shows (list, one chat, or that chat minimised).
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { type Box, bootDock, bootTab } from "./boot.ts";
  import type { ChatState, UnlockOutcome } from "./core/chat.ts";
  import { type ConversationId, unreadChats } from "./core/conversations.ts";
  import type { DockLayout } from "./core/dock.ts";
  import { CHECK_LENGTH, KEY_FILE_NAME, keyFileText, matchesEnd } from "./core/recovery-key.ts";
  import Conversations from "#lib/components/chat/conversations.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Label } from "@unset-sh/ui/components/ui/label/index.js";

  const dock = new URLSearchParams(window.location.search).has("dock") && window.parent !== window;

  let view = $state<ChatState>({ kind: "signing_in" });
  let ending = $state("");
  let endWrong = $state(false);
  let checking = $state(false);
  let typedKey = $state("");
  let unlockProblem: Exclude<UnlockOutcome, "unlocked"> | null = $state(null);
  let unlocking = $state(false);
  /** A Message link the shell sent while the box was open: bumped so the list opens it. */
  let asked = $state<{ chatId: string; at: number } | null>(null);
  let layout: DockLayout = $state("list");
  let box: Box | null = null;

  /** What a password manager files the key under. */
  const KEY_NAME = "unset.cc messages recovery key";

  const WORDS = {
    signing_in: { title: "Opening your messages", text: "One moment." },
    setting_up: { title: "Protecting your messages", text: "One moment." },
    save_key: {
      title: "Save your recovery key",
      text: "A new browser needs your passkey and this key to read your messages. Nobody else has the key, and we cannot get it back for you.",
    },
    setup_elsewhere: {
      title: "Finish in your other browser",
      text: "Your messages are being set up in another browser. Finish there, or try again here in a few minutes.",
    },
    locked: {
      title: "Unlock your messages",
      text: "You signed in to this browser with your passkey. To read and send messages here, also enter your recovery key.",
    },
    ready: { title: "Messages", text: "" },
    open_elsewhere: {
      title: "Your messages are open in another tab",
      text: "Messages open in one tab at a time. Go back to that tab, or use them here, which closes them there.",
    },
    error: { title: "Messages could not open", text: "Try again in a moment." },
  } as const;
  const CHECK_WORDS = {
    title: "Check your recovery key",
    text: `To check you have saved it, type the last ${CHECK_LENGTH} characters of your recovery key.`,
  } as const;
  const UNLOCK_PROBLEMS = {
    wrong_key: "That is not your recovery key. Check it and try again.",
    unfinished: "Setting up is not finished yet. Finish it in the browser where you started.",
    failed: "Your messages could not be unlocked. Try again in a moment.",
  } as const;
  const ERRORS: Record<Extract<ChatState, { kind: "error" }>["code"], string> = {
    ticket_refused: "Your sign-in link has expired.",
    busy: "This browser is signing in already.",
    rate_limited: "Too many tries, wait a minute.",
    unavailable: "Messages are not available right now.",
    keys_unavailable: "This browser could not open its key store. Private windows may not allow it.",
    sync_timeout: "Messages took too long to load.",
    setup_failed: "Your messages could not be protected.",
    session_refused: "Your session was ended.",
    tab_lock_unavailable: "This browser cannot keep messages to one tab.",
    no_shell: "The chat box could not reach unset.sh.",
  };

  const words = $derived(view.kind === "save_key" && checking ? CHECK_WORDS : WORDS[view.kind]);

  function download(key: string) {
    const url = URL.createObjectURL(new Blob([keyFileText(key)], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = KEY_FILE_NAME;
    link.click();
    URL.revokeObjectURL(url);
  }

  function saved(event: SubmitEvent) {
    event.preventDefault();
    ending = "";
    endWrong = false;
    checking = true;
  }

  function checkEnd(event: SubmitEvent) {
    event.preventDefault();
    if (view.kind !== "save_key") return;
    endWrong = !matchesEnd(ending, view.key);
    if (endWrong) return;
    checking = false;
    view.save();
  }

  async function tryKey(event: SubmitEvent) {
    event.preventDefault();
    if (view.kind !== "locked" || unlocking) return;
    unlocking = true;
    const outcome = await view.unlock(typedKey);
    unlocking = false;
    unlockProblem = outcome === "unlocked" ? null : outcome;
    if (outcome === "unlocked") typedKey = "";
  }

  function show(next: DockLayout) {
    layout = next;
    box?.layout(next);
  }

  function retry() {
    window.location.replace(dock ? "/?dock" : "/");
  }

  onMount(() => {
    if (!dock) return void bootTab((next) => (view = next));
    box = bootDock(
      (next) => (view = next),
      (chatId) => {
        asked = { chatId: chatId ?? "not_found", at: Date.now() };
        show("chat");
      },
      () => show("list"),
    );
  });

  // The chat icon's number, while the box is ready.
  $effect(() => {
    if (!dock || view.kind !== "ready") return;
    return view.conversations.watchList((list) => box?.count(unreadChats(list)));
  });

  // Primitives, so a state reported again does not open the link again.
  const openWith = $derived(asked?.chatId ?? (view.kind === "ready" ? view.openWith : null));
  const openAt = $derived(asked?.at ?? 0);
  const opened = (id: ConversationId | null) => dock && show(id === null ? "list" : "chat");
</script>

<main class={dock ? "flex h-dvh flex-col" : "mx-auto flex min-h-dvh max-w-3xl flex-col p-4"} data-state={view.kind}>
  {#if view.kind === "ready"}
    <Conversations
      conversations={view.conversations}
      names={view.names}
      {openWith}
      {openAt}
      {dock}
      {layout}
      onOpened={opened}
      onMinimise={() => show("minimised")}
      onRestore={() => show("chat")}
      onClose={() => box?.close()}
    />
  {:else}
    <div class="flex flex-1 flex-col justify-center" aria-live="polite">
      <Card.Root class={dock ? "border-0 shadow-none" : undefined}>
        <Card.Header>
          <Card.Title><h1>{words.title}</h1></Card.Title>
          <Card.Description>{words.text}</Card.Description>
        </Card.Header>
        <Card.Content>
          {#if view.kind === "save_key" && !checking}
            <form class="flex flex-col gap-4" onsubmit={saved}>
              <input class="hidden" name="username" autocomplete="username" value={KEY_NAME} readonly tabindex="-1" />
              <div class="flex flex-col gap-2">
                <Label for="recovery-key">Your recovery key</Label>
                <Input
                  id="recovery-key"
                  name="recovery-key"
                  class="font-mono"
                  readonly
                  autocomplete="new-password"
                  spellcheck="false"
                  value={view.key}
                />
              </div>
              <Button type="button" variant="outline" onclick={() => view.kind === "save_key" && download(view.key)}>
                Download
              </Button>
              <Button type="submit">I have saved my key</Button>
            </form>
          {:else if view.kind === "save_key"}
            <form class="flex flex-col gap-4" onsubmit={checkEnd}>
              <div class="flex flex-col gap-2">
                <Label for="key-end">Last {CHECK_LENGTH} characters of your key</Label>
                <Input
                  id="key-end"
                  class="font-mono"
                  autocomplete="off"
                  spellcheck="false"
                  aria-invalid={endWrong}
                  aria-describedby={endWrong ? "key-end-wrong" : undefined}
                  bind:value={ending}
                />
                {#if endWrong}
                  <p id="key-end-wrong" class="text-sm" role="alert">
                    That does not match the end of your key. Check what you saved and try again.
                  </p>
                {/if}
              </div>
              <Button type="submit">Continue</Button>
              <Button type="button" variant="outline" onclick={() => (checking = false)}>Show my key again</Button>
            </form>
          {:else if view.kind === "locked"}
            <form class="flex flex-col gap-4" onsubmit={tryKey}>
              <input class="hidden" name="username" autocomplete="username" value={KEY_NAME} readonly tabindex="-1" />
              {#if dock}
                <p class="text-sm">
                  This chat box counts as its own browser, so it asks for your key once, even if you unlocked messages
                  on unset.cc.
                </p>
              {/if}
              <div class="flex flex-col gap-2">
                <Label for="unlock-key">Recovery key</Label>
                <Input
                  id="unlock-key"
                  name="recovery-key"
                  type="password"
                  class="font-mono"
                  autocomplete="current-password"
                  spellcheck="false"
                  required
                  aria-invalid={unlockProblem === "wrong_key"}
                  aria-describedby={unlockProblem === null ? undefined : "unlock-problem"}
                  bind:value={typedKey}
                />
              </div>
              {#if unlockProblem !== null}
                <Alert.Root id="unlock-problem">
                  <Alert.Description>{UNLOCK_PROBLEMS[unlockProblem]}</Alert.Description>
                </Alert.Root>
              {/if}
              <Button type="submit" disabled={unlocking}>{unlocking ? "Unlocking…" : "Unlock"}</Button>
            </form>
          {:else if view.kind === "open_elsewhere"}
            <Button onclick={() => view.kind === "open_elsewhere" && view.useHere()}>Use here</Button>
          {:else if view.kind === "error"}
            <div class="flex flex-col items-start gap-4">
              <p>{ERRORS[view.code]}</p>
              <Button onclick={retry}>Try again</Button>
            </div>
          {:else if view.kind === "setup_elsewhere"}
            <Button onclick={retry}>Try again</Button>
          {/if}
        </Card.Content>
      </Card.Root>
    </div>
  {/if}
</main>
