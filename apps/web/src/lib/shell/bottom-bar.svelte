<!--
  A member's phone navigation, fixed to the bottom of the screen where a thumb reaches: Dashboard, Explore, Create,
  Messages and Your page. Wider screens keep these in the top bar. Links work without script; Create and Messages
  open the same native popovers as the top bar's buttons.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { type Shell, SHELL_TEXT as T } from "#lib/shell/nav.ts";

  let {
    shell,
    ownActor,
    ownAvatar,
    createId,
    messagesLabel,
    messagesBadge,
    onMessages,
  }: {
    shell: Shell;
    ownActor: string | null;
    ownAvatar: string | null | undefined;
    createId: string;
    messagesLabel: string;
    messagesBadge: string | null;
    onMessages: (event: MouseEvent, from: HTMLElement) => void;
  } = $props();

  const onOwnPage = $derived(
    ownActor !== null &&
      (page.data.profile as { readonly did?: unknown } | null | undefined)?.did === ownActor &&
      page.route.id?.endsWith("@[actor=actor]") === true,
  );
  const item =
    "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs text-muted-foreground no-underline hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground";
</script>

{#snippet badge(text: string | null)}
  {#if text !== null}
    <span
      class="absolute top-1 left-1/2 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] font-medium text-primary-foreground"
      aria-hidden="true">{text}</span
    >
  {/if}
{/snippet}

<nav
  aria-label={T.phoneNav}
  class="fixed inset-x-0 bottom-0 z-10 border-t bg-sidebar pb-[env(safe-area-inset-bottom)] sm:hidden"
  data-bottom-bar
>
  <ul class="m-0 flex list-none items-stretch gap-1 px-2 py-1">
    <li class="flex flex-1">
      <a href={resolve("/(app)/home")} class={item} aria-current={page.route.id === "/(app)/home" ? "page" : undefined}>
        <Icon name="home" size={24} /><span>{T.home}</span>
      </a>
    </li>
    <li class="flex flex-1">
      <a
        href={resolve("/(app)/explore")}
        class={item}
        aria-current={page.route.id?.startsWith("/(app)/explore") ? "page" : undefined}
      >
        <Icon name="explore" size={24} /><span>{T.explore}</span>
      </a>
    </li>
    <li class="flex flex-1">
      <button type="button" class={item} popovertarget={createId} popovertargetaction="toggle">
        <span class="flex h-7 w-10 items-center justify-center rounded-md bg-primary text-primary-foreground"
          ><Icon name="add" size={20} /></span
        ><span>{T.create}</span>
      </button>
    </li>
    <li class="flex flex-1">
      {#if shell.chat !== null}
        <a
          href="{shell.chat}/"
          rel="external"
          class={item}
          aria-label={messagesLabel}
          onclick={(event) => onMessages(event, event.currentTarget)}
        >
          <Icon name="comment" size={24} /><span aria-hidden="true">{T.messages}</span>{@render badge(messagesBadge)}
        </a>
      {:else}
        <button type="button" class={item} popovertarget="messages-menu" popovertargetaction="toggle">
          <Icon name="comment" size={24} /><span>{T.messages}</span>
        </button>
      {/if}
    </li>
    <li class="flex flex-1">
      <a
        href={ownActor === null
          ? resolve("/(app)/settings/profile")
          : resolve("/(app)/@[actor=actor]", { actor: ownActor })}
        class={item}
        aria-current={onOwnPage ? "page" : undefined}
      >
        {#if ownActor === null}
          <Icon name="profile" size={24} />
        {:else}
          <span class="relative size-6 overflow-hidden rounded-full bg-muted">
            <MemberAvatar
              did={ownActor}
              size={24}
              class="size-full"
              {...ownAvatar === undefined ? {} : { avatar: ownAvatar }}
            />
          </span>
        {/if}<span>{T.yourPage}</span>
      </a>
    </li>
  </ul>
</nav>
