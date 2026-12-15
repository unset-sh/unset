<!--
  The chat page: one setup or unlock screen for where the page stands, then the conversations. Setup runs only in a
  unset.cc tab, at `/setup?return=<path>` when onboarding sends the member; the key is shown once and "I've saved my
  recovery key" is the confirmation. A chat passkey is then offered (on Safari in the box, a tab first, since Safari
  makes no passkey in a frame). A browser that is not cross-signed is locked until the passkey or recovery key unlocks it.
  In the box framed on unset.sh (`/?dock`) only the locked, unlock, setup-prompt and ready states show, and the box tells
  the shell what it shows.
-->
<script lang="ts">
  import { onMount, tick } from "svelte";
  import { type Box, bootDock, bootTab } from "./boot.ts";
  import type { ChatState, UnlockOutcome } from "./domain/chat.ts";
  import type { AddOutcome } from "./domain/passkey-unlock.ts";
  import { historyFile, unreadChats } from "./domain/conversations.ts";
  import { type DockLayout, webOriginOf } from "./domain/dock.ts";
  import { setupReturn, wantsStep } from "./domain/sign-in.ts";
  import Conversations from "#lib/components/chat/conversations.svelte";
  import DockMenu from "#lib/components/chat/dock-menu.svelte";
  import DockWindow from "#lib/components/chat/dock-window.svelte";
  import Feedback from "#lib/components/setup/feedback.svelte";
  import SetupScreen from "#lib/components/setup/setup-screen.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";

  const dock = new URLSearchParams(window.location.search).has("dock") && window.parent !== window;
  const webOrigin = webOriginOf(document.querySelector('meta[name="unset-web-origin"]')?.getAttribute("content"));

  let view = $state<ChatState>({ kind: "signing_in" });
  let copied = $state(false);
  let leaving = $state(false);
  let left = false;
  let askingNewKey = $state(false);
  /** "Unlock older messages with an old recovery key", and what the last try came to. */
  let askingOldKey = $state(false);
  let oldKey = $state("");
  let oldKeyBusy = $state(false);
  let oldKeyOutcome = $state<"unlocked" | "wrong_key" | "failed" | "none" | null>(null);
  /** The same screen for "Restore from my space": the key opens the copy the member's own space keeps. */
  let fromSpace = $state(false);
  /** "Lost your passkey and recovery key?": what a reset means, before its hop. */
  let explainingLost = $state(false);
  let lostOffered = false;
  let typedKey = $state("");
  let typing = $state(false);
  let unlockProblem: Exclude<UnlockOutcome, "unlocked"> | null = $state(null);
  let unlocking = $state(false);
  let adding = $state(false);
  let added: AddOutcome | null = $state(null);
  let empty = $state(false);
  /** The box's chrome while it is not ready: the shell's chat icon opens the menu, "Unlock messages" the window. */
  let menuOpen = $state(false);
  let windowOpen = $state(false);
  let newKeyOffered = false;
  let downloading = $state(false);

  /** "Download my messages": decrypted here and saved by this browser; nothing is sent to a server of ours. */
  async function downloadMessages() {
    if (view.kind !== "ready" || downloading) return;
    downloading = true;
    const { conversations, names } = view;
    try {
      const history = await conversations.history();
      const named = await Promise.all(history.map(async (c) => ({ ...c, name: (await names(c.with))?.name ?? null })));
      const now = Date.now();
      const url = URL.createObjectURL(new Blob([historyFile(named, now)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `unset-messages-${new Date(now).toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url));
    } finally {
      downloading = false;
    }
  }
  /** A Message link the shell sent while the box was open: bumped so the list opens it. */
  let asked = $state<{ chatId: string; at: number } | null>(null);
  let box: Box | null = $state(null);
  /** What the box last told the shell it shows, from the conversations too. */
  let shownLayout: DockLayout = { menu: false, window: "none" };

  /** "Back to unset" for a tab onboarding opened; read again once the hop has put the way back in the address bar. */
  const back = $derived(view.kind === "signing_in" ? null : setupReturn(window.location, webOrigin));
  const home = $derived(back ?? (webOrigin === null ? null : `${webOrigin}/`));

  /** What a password manager files the key under. */
  const KEY_NAME = "unset.cc messages recovery key";

  const UNLOCK_PROBLEMS = {
    wrong_key: { title: "That key didn't work", text: "Check your recovery key and try again." },
    unfinished: {
      title: "Messages setup is incomplete",
      text: "Your recovery key was not confirmed as saved. Finish setup first.",
    },
    failed: { title: "Your messages are still locked", text: "Something went wrong. Try again in a moment." },
  } as const;
  const ERRORS: Record<Extract<ChatState, { kind: "error" }>["code"], string> = {
    ticket_refused: "Your sign-in link has expired.",
    passkey_refused: "Your passkey did not sign you in. Try again, or use your recovery key.",
    busy: "This browser is signing in already.",
    rate_limited: "Too many tries, wait a minute.",
    unavailable: "Messages are not available right now.",
    keys_unavailable: "This browser could not open its key store. Private windows may not allow it.",
    sync_timeout: "Messages took too long to load.",
    setup_failed: "Your messages could not be protected.",
    session_refused: "Your session was ended.",
    tab_lock_unavailable: "This browser cannot keep messages to one tab.",
    no_shell: "The Messages box could not reach unset.",
  };

  async function copyKey() {
    if (view.kind !== "save_key") return;
    await navigator.clipboard.writeText(view.key).then(
      () => (copied = true),
      () => (copied = false),
    );
  }

  /** The key as a text file this browser saves; nothing is sent anywhere. */
  function downloadKey() {
    if (view.kind !== "save_key") return;
    const text = [
      "Your Messages recovery key",
      "",
      view.key,
      "",
      "It opens your messages on a new device, or if you can't use your passkey. Keep it private.",
      `Saved ${new Date().toISOString().slice(0, 10)}.`,
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: "unset-recovery-key.txt" });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url));
  }

  function saved(event: SubmitEvent) {
    event.preventDefault();
    if (view.kind !== "save_key") return;
    copied = false;
    view.save();
  }

  /** Back, "Setup" or "Back to unset" on a key not yet confirmed: leave_key first. A new key's Back cancels it. */
  function leave(event: MouseEvent) {
    if (view.kind !== "save_key") return;
    event.preventDefault();
    if (view.cancel === undefined) leaving = true;
    else view.cancel();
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

  async function addPasskey() {
    if (view.kind !== "offer_passkey" || adding) return;
    adding = true;
    added = await view.add();
    adding = false;
    // Added with an unlocking copy: nothing more to say, the chat opens.
    if (added === "added") skipPasskey();
  }

  function skipPasskey() {
    if (view.kind !== "offer_passkey") return;
    added = null;
    view.skip();
  }

  function retry() {
    window.location.replace(dock ? "/?dock" : "/");
  }

  /** The box's layout while it is not ready; once ready, the conversations report their own. */
  function report(next: DockLayout) {
    if (view.kind !== "ready") box?.layout(next);
  }

  function closeMenu() {
    menuOpen = false;
    report({ menu: false, window: windowOpen ? "open" : "none" });
  }

  function openWindow() {
    menuOpen = false;
    windowOpen = true;
    report({ menu: false, window: "open" });
  }

  /** The "Unlock messages" button: the window it opens takes focus, since the button that had it goes with the menu. */
  let unlockWindow = $state<HTMLElement>();
  function unlock() {
    openWindow();
    void tick().then(() => unlockWindow?.focus());
  }

  function closeWindow() {
    windowOpen = false;
    report({ menu: menuOpen, window: "none" });
  }

  onMount(() => {
    if (!dock) {
      return void bootTab((next) => {
        // Security settings' "Get a new recovery key" lands at /setup?step=new-key, "Unlock older messages" at
        // ?step=old-key: asked once, when the chat is ready. The box's "Lost your passkey…" opens ?step=lost.
        if (next.kind === "ready" && !newKeyOffered) {
          newKeyOffered = true;
          askingNewKey = wantsStep(window.location, "new-key");
          askingOldKey = wantsStep(window.location, "old-key");
        }
        if ((next.kind === "locked" || next.kind === "passkey") && !lostOffered) {
          lostOffered = true;
          explainingLost = wantsStep(window.location, "lost");
        }
        view = next;
      });
    }
    const booted = bootDock(
      (next) => {
        // Unlocked in the window: the list stays in view, and a chat asked for opens over it.
        if (next.kind === "ready" && view.kind !== "ready" && windowOpen) menuOpen = true;
        // Another tab took chat while a conversation showed: the window stays, saying so, rather than going blank.
        const taken = next.kind === "open_elsewhere" && view.kind === "ready" && !menuOpen;
        view = next;
        if (taken && shownLayout.window !== "none") openWindow();
      },
      () => {
        if (view.kind !== "ready") openWindow();
      },
      (chatId) => (asked = { chatId: chatId ?? "not_found", at: Date.now() }),
      (open) => {
        menuOpen = open;
        report({ menu: open, window: windowOpen ? "open" : "none" });
      },
    );
    box = {
      ...booted,
      layout: (layout) => {
        shownLayout = layout;
        booted.layout(layout);
      },
    };
  });

  // The tab may close while the key is shown and not yet confirmed: the browser asks first.
  $effect(() => {
    if (dock || view.kind !== "save_key" || view.cancel !== undefined) return;
    const ask = (event: BeforeUnloadEvent) => left || event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  });

  // The chat icon's number, while the box is ready; in a setup tab, whether there is anything to show yet.
  $effect(() => {
    if (view.kind !== "ready") return;
    if (!dock) return view.conversations.watchList((list) => (empty = list.length === 0));
    return view.conversations.watchList((list) => box?.count(unreadChats(list)));
  });

  // Primitives, so a state reported again does not open the link again.
  const openWith = $derived(asked?.chatId ?? (view.kind === "ready" ? view.openWith : null));
  const openAt = $derived(asked?.at ?? 0);
</script>

<main
  class={[dock ? "relative flex h-dvh flex-col" : "flex min-h-dvh flex-col", "print:hidden"]}
  data-state={view.kind}
>
  {#if view.kind === "ready" && !askingNewKey && !askingOldKey && !(back !== null && empty)}
    <Conversations
      conversations={view.conversations}
      names={view.names}
      {openWith}
      {openAt}
      {dock}
      {box}
      blocks={webOrigin === null ? null : `${webOrigin}/settings/blocked`}
      history={webOrigin === null ? null : `${webOrigin}/settings/security#recovery-title`}
      bind:menu={menuOpen}
    />
    {#if !dock}
      <footer class="mx-auto flex w-full max-w-3xl justify-end p-4">
        {#if view.copySignIn}
          <p class="mr-auto self-center text-sm text-muted-foreground" role="status">
            Sign out of unset and sign in again to keep a copy of your message keys in your own space.
          </p>
        {/if}
        {#if view.fromSpace !== undefined}
          <Button
            variant="ghost"
            onclick={() => {
              fromSpace = true;
              askingOldKey = true;
            }}>Restore from my space</Button
          >
        {/if}
        <Button variant="ghost" onclick={downloadMessages} disabled={downloading}
          >{downloading ? "Preparing your messages…" : "Download my messages"}</Button
        >
        <Button variant="ghost" onclick={() => (askingOldKey = true)}>Unlock older messages</Button>
        <Button variant="ghost" onclick={() => (askingNewKey = true)}>Get a new recovery key</Button>
      </footer>
    {/if}
  {:else if !dock}
    {@render screen()}
  {:else if menuOpen}
    <DockMenu onClose={closeMenu}>
      {#if view.kind === "locked" || view.kind === "passkey"}
        <div class="flex flex-col gap-3 px-3 pt-1 pb-2">
          <p class="font-medium">Unlock your messages</p>
          <p class="text-sm text-muted-foreground">Unlock to see your conversations and messages.</p>
          <Button data-menu-item onclick={unlock}>Unlock messages</Button>
        </div>
      {:else}
        {@render screen()}
      {/if}
    </DockMenu>
  {:else if windowOpen}
    <DockWindow bind:ref={unlockWindow} title={messagesTitle} onClose={closeWindow} closeLabel="Close Messages">
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">{@render screen()}</div>
    </DockWindow>
  {/if}
</main>

<!-- What "Print" puts on paper: the key and what it is for, nothing else of the page. -->
{#if view.kind === "save_key"}
  <section class="hidden flex-col gap-4 p-8 text-black print:flex">
    <h1 class="text-xl font-semibold">Your Messages recovery key</h1>
    <p class="font-mono text-lg break-all">{view.key}</p>
    <p>It opens your messages on a new device, or if you can't use your passkey. Keep this paper private.</p>
  </section>
{/if}

{#snippet messagesTitle()}Messages{/snippet}

{#snippet lostLink()}
  {#if dock}
    <a class="text-sm text-muted-foreground underline" href="/setup?step=lost" target="_blank" rel="noopener"
      >Lost your passkey and recovery key?</a
    >
  {:else if (view.kind === "locked" || view.kind === "passkey") && view.lost !== undefined}
    <Button variant="link" class="h-auto px-0 text-muted-foreground" onclick={() => (explainingLost = true)}
      >Lost your passkey and recovery key?</Button
    >
  {/if}
{/snippet}

{#snippet screen()}
  {#if (view.kind === "locked" || view.kind === "passkey") && explainingLost && view.lost !== undefined}
    <SetupScreen
      eyebrow="Messages · Start over"
      title="Start over with a new recovery key?"
      text="If you've lost your recovery key and every Messages passkey, you can reset your messages key."
    >
      <ul class="m-0 flex list-disc flex-col gap-2 ps-5 text-sm">
        <li>
          Your old messages stay locked until you enter your old recovery key or use a passkey you had before. If you
          find either later, they unlock.
        </li>
        <li>
          People you've chatted with, and anyone who starts a chat with you in the next 30 days, will see that your
          recovery key changed and may be asked to check it's you.
        </li>
        <li>
          You'll confirm it's you on unset, and we'll put a notice in your inbox, so you'll know if it wasn't you.
        </li>
      </ul>
      {#snippet actions()}
        <Button size="lg" onclick={() => (view.kind === "locked" || view.kind === "passkey") && view.lost?.()}
          >Continue</Button
        >
        <Button size="lg" variant="ghost" onclick={() => (explainingLost = false)}>Cancel</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "lost_confirm"}
    <SetupScreen
      eyebrow="Messages · Start over"
      title="Reset your messages key?"
      text="You confirmed it's you. Resetting gives you a new recovery key to save next."
    >
      <Feedback
        title="Your old messages stay locked"
        text="They stay locked until you enter your old recovery key or use a passkey you had before. People you chat with will see that your recovery key changed."
      />
      {#snippet actions()}
        <Button size="lg" onclick={() => view.kind === "lost_confirm" && view.reset()}>Reset and get a new key</Button>
        {#if home !== null}
          <Button size="lg" variant="ghost" href={home}>Cancel</Button>
        {/if}
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "ready" && askingOldKey}
    <SetupScreen
      eyebrow="Messages · Older messages"
      title={fromSpace ? "Restore from my space" : "Unlock older messages"}
      text={fromSpace
        ? "Your own space keeps an encrypted copy of your message keys. Enter the recovery key you had when it was made, and the messages it holds open here."
        : "Enter a recovery key you used before a reset, or use a passkey you had then. The messages it locked open here, and then open with your current key too."}
    >
      <form
        id="old-key"
        class="flex flex-col gap-4"
        onsubmit={async (event) => {
          event.preventDefault();
          if (view.kind !== "ready" || oldKeyBusy) return;
          oldKeyBusy = true;
          oldKeyOutcome = await (fromSpace && view.fromSpace !== undefined ? view.fromSpace : view.oldKey)(oldKey);
          oldKeyBusy = false;
          if (oldKeyOutcome === "unlocked") oldKey = "";
        }}
      >
        <Input
          id="old-key-input"
          name="old-recovery-key"
          type="password"
          aria-label={fromSpace ? "Recovery key" : "Old recovery key"}
          placeholder={fromSpace ? "Recovery key" : "Old recovery key"}
          class="font-mono"
          autocomplete="off"
          spellcheck="false"
          required
          aria-invalid={oldKeyOutcome === "wrong_key"}
          aria-describedby={oldKeyOutcome === null ? undefined : "old-key-outcome"}
          bind:value={oldKey}
        />
        {#if oldKeyOutcome !== null}
          <div id="old-key-outcome">
            <Feedback
              live
              title={oldKeyOutcome === "unlocked"
                ? fromSpace
                  ? "Messages restored"
                  : "Older messages unlocked"
                : oldKeyOutcome === "wrong_key"
                  ? fromSpace
                    ? "That key doesn't open the copy in your space"
                    : "That key didn't open any older messages"
                  : oldKeyOutcome === "none"
                    ? "No older passkey is kept"
                    : "Your older messages are still locked"}
              text={oldKeyOutcome === "unlocked"
                ? "They now open with your current key too. Have another old key? Enter it as well."
                : oldKeyOutcome === "wrong_key"
                  ? "Check the key, or try another one you used before."
                  : oldKeyOutcome === "none"
                    ? "None of your passkeys was set up before a reset. Enter your old recovery key instead."
                    : "Something went wrong, or the passkey wasn't used. Try again in a moment."}
            />
          </div>
        {/if}
      </form>
      {#snippet actions()}
        <Button size="lg" type="submit" form="old-key" disabled={oldKeyBusy}>
          {oldKeyBusy ? "Unlocking…" : fromSpace ? "Restore messages" : "Unlock older messages"}
        </Button>
        {#if !fromSpace && view.kind === "ready" && view.oldPasskey !== undefined}
          <Button
            size="lg"
            variant="outline"
            disabled={oldKeyBusy}
            onclick={async () => {
              if (view.kind !== "ready" || view.oldPasskey === undefined || oldKeyBusy) return;
              oldKeyBusy = true;
              oldKeyOutcome = await view.oldPasskey();
              oldKeyBusy = false;
            }}><Icon name="tabler:key" size={16} />Use an older passkey</Button
          >
        {/if}
        <Button
          size="lg"
          variant="ghost"
          href={back ?? undefined}
          onclick={() => {
            askingOldKey = false;
            fromSpace = false;
            oldKeyOutcome = null;
          }}>Done</Button
        >
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "ready" && askingNewKey}
    <!-- A screen of its own, not ui's alert-dialog: bits-ui sets inline styles, which this page's rules refuse. -->
    <SetupScreen
      eyebrow="Messages · New key"
      title="Get a new recovery key?"
      text="Your current recovery key and every Messages passkey stop unlocking your messages. You'll save the new key and add a Messages passkey again on each device."
    >
      <Feedback
        title="Your messages stay"
        text="Your message history moves to the new key. Your old key still unlocks older messages, until you delete your message history in unset."
      />
      {#snippet actions()}
        <Button
          size="lg"
          onclick={() => {
            askingNewKey = false;
            if (view.kind === "ready") view.newKey();
          }}>Get a new key</Button
        >
        <Button size="lg" variant="ghost" href={back ?? undefined} onclick={() => (askingNewKey = false)}>Cancel</Button
        >
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "ready"}
    <SetupScreen
      eyebrow="Messages · Ready"
      title="Your messages"
      text="Start a conversation when you're ready."
      setup={back}
    >
      <Feedback title="No conversations yet" text="New conversations will appear here." />
      {#snippet actions()}
        <Button size="lg" href={back}>Back to home</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "save_key" && leaving}
    <SetupScreen
      eyebrow="Messages · Unsaved key"
      title="Leave messages setup?"
      text="Your recovery key has not been confirmed as saved."
    >
      <Feedback title="Save it before leaving" text="You may not be able to see this key again after leaving setup." />
      {#snippet actions()}
        <Button size="lg" onclick={() => (leaving = false)}>Keep setting up</Button>
        <Button size="lg" variant="ghost" href={back} onclick={() => (left = true)}>Leave for now</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "save_key"}
    <SetupScreen
      eyebrow="Messages · Save key"
      title="Save your recovery key"
      text="This key opens your messages if you lose your devices or Messages passkeys. Copy it into a password manager, download it, or print it. It is shown only once: if you reload this page, a new key is made and this one stops working."
      setup={back}
      onsetup={leave}
    >
      <form id="save-key" class="flex flex-col gap-4" onsubmit={saved}>
        <input class="hidden" name="username" autocomplete="username" value={KEY_NAME} readonly tabindex="-1" />
        <Feedback title="Recovery key">
          <!-- The key wraps where people read it; the field beside it is the one a password manager saves (unverified). -->
          <p class="col-start-2 font-mono break-all" aria-hidden="true">{view.key}</p>
          <Input
            id="recovery-key"
            name="recovery-key"
            aria-label="Recovery key"
            class="sr-only"
            readonly
            autocomplete="new-password"
            spellcheck="false"
            value={view.key}
          />
        </Feedback>
        <div class="flex flex-wrap gap-2">
          <Button size="lg" variant="outline" class="flex-1" onclick={copyKey}>{copied ? "Copied" : "Copy"}</Button>
          <Button size="lg" variant="outline" class="flex-1" onclick={downloadKey}>Download</Button>
          <Button size="lg" variant="outline" class="flex-1" onclick={() => window.print()}>Print</Button>
        </div>
        <p class="text-sm text-muted-foreground">
          Keep this key private. You'll need it on a new device, or if you can't use a Messages passkey. Without it, old
          messages stay locked.
        </p>
      </form>
      {#snippet actions()}
        <Button size="lg" type="submit" form="save-key">I've saved my recovery key</Button>
        {#if view.kind === "save_key" && (view.cancel !== undefined || back !== null)}
          <Button size="lg" variant="ghost" href={view.cancel === undefined ? back : undefined} onclick={leave}>
            Back
          </Button>
        {/if}
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "offer_passkey" && adding}
    <SetupScreen
      eyebrow="Messages · Passkey"
      title="Confirm on your device"
      text="Follow the prompt to use your passkey."
      setup={back}
      compact={dock}
    >
      <Feedback title="Waiting for your device" text="Your browser or password manager shows the passkey prompt." />
      {#snippet actions()}
        <Button size="lg" disabled>Adding…</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "offer_passkey" && view.tabOnly && added === null}
    <SetupScreen
      eyebrow="Messages · Safari"
      title="Continue in a full tab"
      text="Open messages in a full browser tab to use your passkey."
      compact
    >
      <Feedback title="Nothing is lost" text="Your recovery key is saved. The new tab picks up from here." />
      {#snippet actions()}
        <Button size="lg" onclick={() => box?.setup()}>Open messages in a new tab</Button>
        <Button size="lg" variant="ghost" onclick={skipPasskey}>Later</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "offer_passkey" && (added === "no_prf" || added === "sign_in_again")}
    <SetupScreen eyebrow="Messages · Add passkey" title="Unlock your messages" setup={back} compact={dock}>
      {#if added === "no_prf"}
        <Feedback
          live
          title="Messages passkey added"
          text="This passkey can't unlock your messages on its own, so keep your recovery key. You can add another passkey later."
        />
      {:else}
        <Feedback
          live
          title="Sign in again to add a passkey"
          text="This sign-in is too old to add a Messages passkey."
        />
      {/if}
      {#snippet actions()}
        <Button size="lg" onclick={skipPasskey}>Continue</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "offer_passkey" && (view.made || dock || added === "failed")}
    <SetupScreen
      eyebrow="Messages · Add passkey"
      title="Unlock your messages"
      text="Use your passkey to unlock your encrypted messages."
      setup={back}
      compact={dock}
    >
      {#if added === "failed"}
        <Feedback
          live
          title="Recovery key saved"
          text="Your Messages passkey wasn't added. Try again when you're ready."
        />
      {:else}
        <Feedback title="Recovery key saved" text="You told us you saved it. Keep it somewhere safe." />
      {/if}
      <!-- In place, so reading it never leaves the step that offers the passkey. -->
      <details class="rounded-md border px-4 py-3 text-sm">
        <summary class="cursor-pointer font-medium">Which passkey?</summary>
        <p class="mt-2 text-muted-foreground">
          The passkey you sign in to unset with unlocks your messages too. Where this browser can't use it, you add a
          Messages passkey instead. An email or authenticator code does not replace your recovery key.
        </p>
      </details>
      {#snippet actions()}
        <Button size="lg" onclick={addPasskey}>Use your passkey</Button>
        {#if added === "failed" && dock}
          <Button size="lg" variant="outline" onclick={() => box?.setup()}>Continue in a full tab</Button>
        {/if}
        <Button size="lg" variant="ghost" href={back ?? undefined} onclick={back === null ? skipPasskey : undefined}>
          Later
        </Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "offer_passkey"}
    <SetupScreen
      eyebrow="Messages · Full tab"
      title="Use your passkey"
      text="Use your device to finish messages setup."
      setup={back}
    >
      <Feedback title="Recovery key saved" text="You do not need to save it again." />
      {#snippet actions()}
        <Button size="lg" onclick={addPasskey}>Use your passkey</Button>
        <Button size="lg" variant="ghost" href={back ?? undefined} onclick={back === null ? skipPasskey : undefined}>
          Return without adding
        </Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "setup_prompt"}
    <SetupScreen
      eyebrow="Messages"
      title="Finish setting up messages"
      text="Save your recovery key to finish. A Messages passkey is optional."
      compact
    >
      {#snippet actions()}
        <Button size="lg" onclick={() => box?.setup()}>Continue setup in a new tab</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "interrupted"}
    <SetupScreen
      eyebrow="Messages · Needs attention"
      title="Messages setup is incomplete"
      text="Your recovery key was not confirmed as saved."
      setup={back}
      compact={dock}
    >
      {#if view.startOver !== undefined}
        <Feedback
          title="Start over to finish"
          text="This setup stopped part way and can't be finished. Start over to get a new recovery key. You'll confirm it's you on unset first. Any older messages stay locked until you enter the recovery key you had then."
        />
      {:else if dock}
        <Feedback title="Finish in a full tab" text="Open messages in a tab to start setup over." />
      {:else if view.restart === undefined}
        <Feedback
          title="Your messages remain locked"
          text="We need to resolve your recovery setup before you can finish."
        />
      {:else}
        <Feedback
          title="Nothing was saved yet"
          text={view.confirmed
            ? "You confirmed with your passkey. Start again to get a new recovery key."
            : "Start again to get a new recovery key. You'll confirm with your passkey first."}
        />
      {/if}
      {#snippet actions()}
        {#if view.kind === "interrupted" && view.startOver !== undefined}
          <Button size="lg" onclick={view.startOver}>Start over</Button>
        {:else if view.kind === "interrupted" && view.restart !== undefined}
          <Button size="lg" onclick={view.restart}>Start setup again</Button>
        {:else if dock}
          <Button size="lg" onclick={() => box?.setup()}>Open messages in a new tab</Button>
        {/if}
        {#if !dock && home !== null}
          <Button
            size="lg"
            variant={view.kind === "interrupted" && (view.restart ?? view.startOver) ? "ghost" : "default"}
            href={home}>Return to unset</Button
          >
        {/if}
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "passkey"}
    <SetupScreen
      eyebrow="Messages · Locked"
      title="Unlock your messages"
      text="Use your passkey to open encrypted messages."
      setup={back}
      compact={dock}
    >
      <Icon name="private" size={24} class="text-muted-foreground" />
      {#snippet actions()}
        <div class="flex flex-wrap gap-2">
          <Button size="lg" class="flex-1" onclick={() => view.kind === "passkey" && view.use()}>
            Unlock with passkey
          </Button>
          <Button size="lg" variant="ghost" onclick={() => view.kind === "passkey" && view.recover()}>
            Use recovery key
          </Button>
        </div>
        {@render lostLink()}
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "locked"}
    <SetupScreen
      eyebrow="Messages · Locked"
      title="Unlock your messages"
      text="Enter your recovery key to open your encrypted messages in this browser."
      setup={back}
      compact={dock}
    >
      <form id="unlock" class="flex flex-col gap-4" onsubmit={tryKey}>
        <input class="hidden" name="username" autocomplete="username" value={KEY_NAME} readonly tabindex="-1" />
        <Input
          id="unlock-key"
          name="recovery-key"
          type={typing ? "text" : "password"}
          aria-label="Recovery key"
          placeholder="Recovery key"
          class="font-mono"
          autocomplete="current-password"
          spellcheck="false"
          required
          aria-invalid={unlockProblem === "wrong_key"}
          aria-describedby={unlockProblem === null ? undefined : "unlock-problem"}
          bind:value={typedKey}
        />
        <label class="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" bind:checked={typing} /> Show key
        </label>
        {#if unlockProblem !== null}
          <div id="unlock-problem">
            <Feedback live {...UNLOCK_PROBLEMS[unlockProblem]} />
          </div>
        {/if}
      </form>
      {#snippet actions()}
        <Button size="lg" type="submit" form="unlock" disabled={unlocking}>
          {unlocking ? "Unlocking…" : "Unlock messages"}
        </Button>
        {@render lostLink()}
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "open_elsewhere"}
    <SetupScreen
      eyebrow="Messages"
      title="Messages is open in another tab"
      text="Messages runs in one tab at a time. Carry on there, or use it here instead."
      compact={dock}
    >
      {#snippet actions()}
        <Button size="lg" onclick={() => view.kind === "open_elsewhere" && view.useHere()}>Use here</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "setup_elsewhere"}
    <SetupScreen
      eyebrow="Messages"
      title="Finish in your other browser"
      text="Your messages are being set up in another browser. Finish there, or set them up here instead. The key shown there will then not work."
      setup={back}
      compact={dock}
    >
      {#snippet actions()}
        <Button size="lg" onclick={() => view.kind === "setup_elsewhere" && view.takeOver()}>Set up here instead</Button
        >
        <Button size="lg" variant="ghost" onclick={retry}>Try again</Button>
      {/snippet}
    </SetupScreen>
  {:else if view.kind === "error"}
    <SetupScreen
      eyebrow="Messages"
      title="Messages could not open"
      text={ERRORS[view.code]}
      setup={back}
      compact={dock}
    >
      {#snippet actions()}
        <Button size="lg" onclick={retry}>Try again</Button>
      {/snippet}
    </SetupScreen>
  {:else}
    <SetupScreen
      eyebrow="Messages"
      title={view.kind === "setting_up" ? "Protecting your messages" : "Opening your messages"}
      text={view.kind === "setting_up" ? "Setting up encryption in this browser…" : "Unlocking your conversations…"}
      compact={dock}
    />
  {/if}
{/snippet}
