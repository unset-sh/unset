<!-- A load that failed: what couldn't load, that nothing changed, and a Try again link that works without script. -->
<script lang="ts">
  import { page } from "$app/state";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { retryHref } from "./retry.ts";

  let { title, class: className = "" }: { title: string; class?: string } = $props();
</script>

<Alert.Root class={className}>
  <Alert.Title>{title}</Alert.Title>
  <Alert.Description>
    <p>Nothing was changed. Try again in a moment.</p>
    <Button href={retryHref(page.url)} variant="outline" size="sm" class="mt-2" data-sveltekit-reload>Try again</Button>
  </Alert.Description>
</Alert.Root>
