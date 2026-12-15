<script lang="ts">
  import "../app.css";
  import favicon from "@unset-sh/brand/icons/unset-favicon.svg?url";
  import touchIcon from "@unset-sh/brand/icons/unset-apple-touch-icon.png?url";
  import Seo from "#lib/components/seo.svelte";
  import { page } from "$app/state";
  import { setPageActions } from "#lib/shell/commands.ts";
  import { mirrorPopoverState } from "#lib/shell/popover-expanded.ts";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();

  setPageActions();

  $effect(mirrorPopoverState);
</script>

<svelte:head>
  <link rel="icon" type="image/svg+xml" href={favicon} />
  <link rel="apple-touch-icon" href={touchIcon} />
</svelte:head>
<Seo seo={page.status === 200 ? page.data.seo : undefined} sharing={page.data.sharing} />

{@render children()}
