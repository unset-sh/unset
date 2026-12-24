<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { resolve } from "$app/paths";
  import { pending } from "#lib/components/pending.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import Moved from "../moved.svelte";
  import WhatYouWrote from "../what-you-wrote.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  /** Null when the form was sent from the page of a community this address no longer leads to. */
  const community = $derived(data.moved || form?.moved ? null : data.community);
  const name = $derived(community === null ? "" : (community.about?.displayName ?? community.handle));
  const written = $derived(form?.written ?? []);
  /**
   * What was refused, each answer once: under the question it answers, the first of equal ones first, or left over when
   * the form no longer asks that.
   */
  const placed = $derived.by(() => {
    const left = [...written];
    const answers = (data.form?.questions ?? []).map((question) => {
      const at = left.findIndex((each) => each.question === question);
      return at === -1 ? "" : (left.splice(at, 1)[0]?.answer ?? "");
    });
    return { answers, left };
  });
  /** What is typed stays with its question of this community: neither another one's nor its equal's further down. */
  const fieldKey = (question: string, index: number) => {
    const equal = (data.form?.questions ?? []).slice(0, index).filter((each) => each === question).length;
    return `${community?.did} ${equal} ${question}`;
  };
  const toCopy = (from: typeof written) =>
    from.filter(({ answer }) => answer !== "").map(({ question, answer }) => ({ label: question, text: answer }));
</script>

<svelte:head><title>{community === null ? "Nothing was saved" : `Ask to join ${name}`} · unset</title></svelte:head>

{#if community === null || data.moved}
  <Moved entries={toCopy(written)} />
{:else}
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
      <!-- Multipart, as URL-encoding makes each byte outside ASCII three, and the questions go along with the answers. -->
      <form
        {@attach pending}
        method="POST"
        enctype="multipart/form-data"
        autocomplete="off"
        action={asOpened(`?community=${community.did}`)}
        class="flex flex-col gap-6"
      >
        {#if form?.error}
          <Alert.Root variant="destructive" role="alert">
            <Alert.Description>{form.error}</Alert.Description>
          </Alert.Root>
        {/if}
        {#if data.form.questions.length > 0}
          <Field.Group>
            {#each data.form.questions as question, index (fieldKey(question, index))}
              <Field.Field>
                <Field.Label for="answer-{index}">{question}</Field.Label>
                <input type="hidden" name="question" value={question} />
                <Textarea
                  id="answer-{index}"
                  name="answer"
                  required
                  maxlength={250}
                  value={placed.answers[index] ?? ""}
                />
              </Field.Field>
            {/each}
          </Field.Group>
          <p class="-mt-3 text-sm text-muted-foreground">Only you and this community's admins see your answers.</p>
        {/if}
        <WhatYouWrote entries={toCopy(placed.left)} />
        <div class="flex flex-wrap gap-2">
          <Button type="submit">Send request</Button>
          <Button href={resolve("/(app)/communities/[actor=actor]", { actor: community.handle })} variant="ghost"
            >Cancel</Button
          >
        </div>
      </form>
    </Card.Content>
  </Card.Root>
{/if}
