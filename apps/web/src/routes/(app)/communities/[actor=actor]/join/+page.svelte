<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { resolve } from "$app/paths";
  import { pending } from "#lib/components/pending.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const name = $derived(data.community.about?.displayName ?? data.community.handle);
  const back = $derived(resolve("/(app)/communities/[actor=actor]", { actor: data.community.handle }));
</script>

<svelte:head><title>Ask to join {name} · unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-xl" role="region" aria-labelledby="join-title">
  <Card.Header>
    <Card.Title><h1 id="join-title">Ask to join {name}</h1></Card.Title>
    <Card.Description>An admin reads your request and lets you in or declines it.</Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-6">
    {#if data.form.rules.length > 0}
      <section aria-labelledby="rules-title" class="flex flex-col gap-3">
        <h2 id="rules-title" class="text-sm font-medium">Rules</h2>
        <ol class="flex list-decimal flex-col gap-2 pl-5">
          {#each data.form.rules as rule, index (index)}
            <li>
              <span class="font-medium">{rule.title}</span>
              {#if rule.text !== undefined}
                <p class="text-sm whitespace-pre-line text-muted-foreground">{rule.text}</p>
              {/if}
            </li>
          {/each}
        </ol>
      </section>
    {/if}
    <form {@attach pending} method="POST" autocomplete="off" action={asOpened("")} class="flex flex-col gap-6">
      {#if form?.error}
        <Alert.Root variant="destructive" role="alert">
          <Alert.Description>{form.error}</Alert.Description>
        </Alert.Root>
      {/if}
      {#if data.form.questions.length > 0}
        <Field.Group>
          {#each data.form.questions as question, index (index)}
            <Field.Field>
              <Field.Label for="answer-{index}">{question}</Field.Label>
              <Textarea
                id="answer-{index}"
                name="answer"
                required
                maxlength={250}
                value={form?.answers?.[index] ?? ""}
              />
            </Field.Field>
          {/each}
        </Field.Group>
        <p class="-mt-3 text-sm text-muted-foreground">Only you and this community's admins see your answers.</p>
      {/if}
      <div class="flex flex-wrap gap-2">
        <Button type="submit">Send request</Button>
        <Button href={back} variant="ghost">Cancel</Button>
      </div>
    </form>
  </Card.Content>
</Card.Root>
