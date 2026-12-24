<!-- In place of a form whose community no longer has this address: nothing was saved, and what was written, to copy. -->
<script lang="ts">
  import type { ComponentProps } from "svelte";
  import { messageOf } from "#lib/errors/index.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import WhatYouWrote from "./what-you-wrote.svelte";

  let { entries }: ComponentProps<typeof WhatYouWrote> = $props();
</script>

<Card.Root class="mx-auto w-full max-w-xl" role="region" aria-labelledby="moved-title">
  <Card.Header>
    <Card.Title><h1 id="moved-title">Nothing was saved</h1></Card.Title>
  </Card.Header>
  <Card.Content class="flex flex-col gap-6">
    <Alert.Root variant="destructive" role="alert">
      <Alert.Description>{messageOf("community.moved")}</Alert.Description>
    </Alert.Root>
    <WhatYouWrote {entries} />
  </Card.Content>
</Card.Root>
