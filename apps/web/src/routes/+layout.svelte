<script lang="ts">
  import "../app.css";
  import favicon from "@unset-sh/brand/logo/unset-mark-on-onyx.svg?url";
  import Seo from "#lib/components/seo.svelte";
  import { page } from "$app/state";
  import { mirrorPopoverState } from "#lib/shell/popover-expanded.ts";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();

  $effect(mirrorPopoverState);
</script>

<svelte:head>
  <link rel="icon" type="image/svg+xml" href={favicon} />
</svelte:head>
<Seo seo={page.status === 200 ? page.data.seo : undefined} />

{@render children()}
