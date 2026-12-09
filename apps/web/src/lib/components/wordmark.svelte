<!--
  The unset.sh wordmark as a link home, for the pages outside the app shell (sign-in, legal), drawn like the shell's
  top bar (components/shell/top-bar.svelte) so every page names the site the same way.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";

  let { class: className = "" }: { class?: string } = $props();
</script>

<a
  href={resolve("/")}
  class="inline-flex min-h-11 items-center font-heading text-xl font-semibold tracking-[-0.04em] whitespace-nowrap text-foreground no-underline {className}"
  aria-label={T.homeLabel}>{T.brandName}<span class="font-normal text-muted-foreground">{T.brandSuffix}</span></a
>
