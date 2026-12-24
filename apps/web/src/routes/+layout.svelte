<script lang="ts">
  import "../app.css";
  import favicon from "@unset-sh/brand/icons/unset-favicon.svg?url";
  import touchIcon from "@unset-sh/brand/icons/unset-apple-touch-icon.png?url";
  import Seo from "#lib/components/seo.svelte";
  import { page } from "$app/state";
  import { setPageActions } from "#lib/shell/commands.ts";
  import { tellOpened } from "#lib/shell/every-tab.ts";
  import { openFor } from "#lib/shell/opened-for.ts";
  import OtherAccountNotice from "#lib/shell/other-account-notice.svelte";
  import SignOutQuestion from "#lib/shell/sign-out-question.svelte";
  import { mirrorPopoverState } from "#lib/shell/popover-expanded.ts";
  import { onMount, untrack } from "svelte";
  import type { LayoutProps } from "./$types";

  let { data, children }: LayoutProps = $props();

  openFor(untrack(() => data.openedFor));
  onMount(tellOpened);

  setPageActions();

  $effect(mirrorPopoverState);
</script>

<svelte:head>
  <link rel="icon" type="image/svg+xml" href={favicon} />
  <link rel="apple-touch-icon" href={touchIcon} />
</svelte:head>
<Seo seo={page.status === 200 ? page.data.seo : undefined} sharing={page.data.sharing} />

<OtherAccountNotice />
{#if data.openedFor !== null}<SignOutQuestion />{/if}
{@render children()}
