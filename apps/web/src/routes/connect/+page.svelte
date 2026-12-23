<script lang="ts">
  // An agent asks for access, in plain sentences, with Allow and Don't allow. After the answer, a meta refresh and a
  // link take the browser back to the agent. No script.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { pending } from "#lib/components/pending.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const done = $derived(form !== null && form !== undefined && "target" in form ? form : null);
  const failed = $derived(form !== null && form !== undefined && "error" in form ? form.error : null);
  const where = $derived(done?.host ?? "the app");
</script>

<svelte:head>
  <title>Connect an app · unset</title>
  {#if done}<meta http-equiv="refresh" content={`0;url=${done.target}`} />{/if}
</svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md items-center px-4">
  <Card.Root class="w-full" role="region" aria-labelledby="connect-title">
    {#if done}
      <Card.Header>
        <Card.Title><h1 id="connect-title">{done.allowed ? "Connected" : "Not connected"}</h1></Card.Title>
        <Card.Description>
          {done.allowed ? "The app can now do what it asked." : "The app was told you said no. It can't see anything."}
          Taking you back to {where}.
        </Card.Description>
      </Card.Header>
      <Card.Footer><Button href={done.target}>Go back to {where}</Button></Card.Footer>
    {:else}
      <Card.Header>
        <Card.Title>
          <h1 id="connect-title">
            {#if data.name}Connect “{data.name}”?{:else}Connect this app?{/if}
          </h1>
        </Card.Title>
        <Card.Description>
          {#if data.host}It comes from <strong>{data.host}</strong> and{:else}It{/if} will take you back to
          <strong>{data.returnsTo}</strong>. An app picks its own name, so only allow it if you started this.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <p class="font-medium">If you allow it, it can:</p>
        <ul class="mt-2 list-disc space-y-1 pl-5">
          {#each data.abilities as ability (ability)}<li>{ability}</li>{/each}
        </ul>
        {#if failed}<p class="mt-4 text-sm text-destructive" role="alert">{failed}</p>{/if}
      </Card.Content>
      <form {@attach pending} method="POST" autocomplete="off" action={asOpened(`?${data.query}`)}>
        <input type="hidden" name="oauth_query" value={data.query} />
        <Card.Footer class="mt-6 flex gap-3">
          <Button type="submit" name="answer" value="allow">Allow</Button>
          <Button type="submit" name="answer" value="refuse" variant="outline">Don't allow</Button>
        </Card.Footer>
      </form>
    {/if}
  </Card.Root>
</main>
