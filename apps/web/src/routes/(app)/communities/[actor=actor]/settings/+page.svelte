<script lang="ts">
  import { resolve } from "$app/paths";
  import { pending } from "#lib/components/pending.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import JoinPolicyFields from "../../join-policy-fields.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const name = $derived(data.community.about?.displayName ?? data.community.handle);
  const current = $derived(form && "saved" in form ? form.saved : data.joinPolicy);
  const back = $derived(resolve("/(app)/communities/[actor=actor]", { actor: data.community.handle }));
</script>

<svelte:head><title>Settings · {name} · Unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-xl" role="region" aria-labelledby="settings-title">
  <Card.Header>
    <Card.Title><h1 id="settings-title">{name} settings</h1></Card.Title>
    <Card.Description>Only admins see this page.</Card.Description>
  </Card.Header>
  <Card.Content>
    <form {@attach pending} method="POST" class="flex flex-col gap-6">
      {#if form && "error" in form}
        <Alert.Root variant="destructive" role="alert">
          <Alert.Description>{form.error}</Alert.Description>
        </Alert.Root>
      {/if}
      <JoinPolicyFields {current} />
      <p class="-mt-3 text-sm text-muted-foreground">
        A change applies to new requests. People already waiting keep their request.
      </p>
      <p role="status" class="text-sm">{form && "saved" in form ? "Saved." : ""}</p>
      <div class="flex flex-wrap gap-2">
        <Button type="submit">Save</Button>
        <Button href={back} variant="ghost">Back to {name}</Button>
      </div>
    </form>
  </Card.Content>
</Card.Root>
