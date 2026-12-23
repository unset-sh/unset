<!--
  Shown by the root layout while this window's reads are refused because another account is signed in
  (./window-reads.svelte.ts). It stays in view above the page, whose data and typed words are still the first member's.
-->
<script lang="ts">
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { readRefused } from "./window-reads.svelte.ts";
</script>

{#if readRefused()}
  <div class="sticky top-0 z-50 bg-background p-2">
    <Alert.Root role="alert">
      <Icon name="warning" size={16} />
      <Alert.Title>This browser is signed in to another account now</Alert.Title>
      <Alert.Description>
        <p class="m-0">
          This page no longer updates. Copy anything you want to keep, then reload. To keep working here, sign in to
          this page's account again in another tab.
        </p>
        <Button variant="outline" class="mt-2 min-h-11" onclick={() => location.reload()}>Reload page</Button>
      </Alert.Description>
    </Alert.Root>
  </div>
{/if}
