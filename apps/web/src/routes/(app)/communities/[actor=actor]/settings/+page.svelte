<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { resolve } from "$app/paths";
  import { pending } from "#lib/components/pending.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import JoinPolicyFields from "../../join-policy-fields.svelte";
  import Moved from "../moved.svelte";
  import type { PageProps } from "./$types";

  const MOST_RULES = 10;
  const MOST_QUESTIONS = 5;

  let { data, form }: PageProps = $props();
  /** Null when the form was sent from the page of a community this address no longer leads to. */
  const opened = $derived(data.moved || (form && "moved" in form && form.moved) ? null : data);
  const name = $derived(opened === null ? "" : (opened.community.about?.displayName ?? opened.community.handle));
  /** Null while nobody can say how people join. */
  const joinPolicy = $derived(form && "saved" in form ? form.saved : (opened?.joinPolicy ?? null));
  /** What a refused save of the request form held, so nothing typed is lost. */
  const refused = $derived(form && "form" in form ? form.form : null);
  const entries = $derived([
    ...(refused?.rules ?? []).flatMap((rule, index) => [
      { label: `Rule ${index + 1}`, text: rule.title },
      ...(rule.text === undefined ? [] : [{ label: "Details", text: rule.text }]),
    ]),
    ...(refused?.questions ?? []).map((text, index) => ({ label: `Question ${index + 1}`, text })),
  ]);
  const shown = $derived(refused ?? opened?.form ?? { rules: [], questions: [] });
  /** The saved entries and one empty slot to add another, while there is room. */
  const rules = $derived(shown.rules.length < MOST_RULES ? [...shown.rules, { title: "", text: "" }] : shown.rules);
  const questions = $derived(shown.questions.length < MOST_QUESTIONS ? [...shown.questions, ""] : shown.questions);
</script>

<svelte:head><title>{opened === null ? "Nothing was saved" : `Settings · ${name}`} · unset</title></svelte:head>

{#if opened === null}
  <Moved {entries} />
{:else}
  <!-- A picture or words chosen for one community never stay on the page of another. -->
  {#key opened.community.did}
    <div class="mx-auto flex w-full max-w-xl flex-col gap-4">
      <Card.Root role="region" aria-labelledby="settings-title">
        <Card.Header>
          <Card.Title><h1 id="settings-title">{name} settings</h1></Card.Title>
          <Card.Description>Only admins see this page.</Card.Description>
        </Card.Header>
        <Card.Content class="flex flex-col gap-6">
          {#if form && "error" in form}
            <Alert.Root variant="destructive" role="alert">
              <Alert.Description>{form.error}</Alert.Description>
            </Alert.Root>
          {/if}
          {#if joinPolicy === null}
            <p class="m-0 text-sm">
              unset can't tell how people join this community right now, so you can't change it here. You can still
              change everything else on this page.
            </p>
          {:else}
            <form
              {@attach pending}
              method="POST"
              autocomplete="off"
              action={asOpened(`?community=${opened.community.did}&/joinPolicy`)}
              class="flex flex-col gap-6"
            >
              <JoinPolicyFields current={joinPolicy} />
              <p class="-mt-3 text-sm text-muted-foreground">
                A change applies to new requests. People already waiting keep their request.
              </p>
              <p role="status" class="text-sm">{form && "saved" in form ? "Saved." : ""}</p>
              <div class="flex flex-wrap gap-2">
                <Button type="submit">Save</Button>
                <Button
                  href={resolve("/(app)/communities/[actor=actor]", { actor: opened.community.handle })}
                  variant="ghost">Back to {name}</Button
                >
              </div>
            </form>
          {/if}
        </Card.Content>
      </Card.Root>

      <Card.Root role="region" aria-labelledby="avatar-title">
        <Card.Header>
          <Card.Title><h2 id="avatar-title">Avatar</h2></Card.Title>
          <Card.Description>Anyone who can see who {name} is sees its avatar.</Card.Description>
        </Card.Header>
        <Card.Content class="flex items-center gap-4">
          <span class="relative flex size-16 shrink-0 overflow-hidden rounded-full">
            <MemberAvatar did={opened.community.did} size={64} avatar={opened.avatar.file} />
          </span>
          <AvatarPicker
            chosen={opened.avatar.file !== null}
            version={opened.avatar.cid}
            community={{ did: opened.community.did, handle: opened.community.handle, name }}
          />
        </Card.Content>
      </Card.Root>

      <Card.Root role="region" aria-labelledby="join-form-title">
        <Card.Header>
          <Card.Title><h2 id="join-form-title">Request form</h2></Card.Title>
          <Card.Description>
            When people ask to join, they see these rules and answer these questions. Anyone can read the rules and
            questions; only admins see the answers.
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <form
            {@attach pending}
            method="POST"
            autocomplete="off"
            action={asOpened(`?community=${opened.community.did}&/joinForm`)}
            class="flex flex-col gap-6"
          >
            {#if form && "formError" in form}
              <Alert.Root variant="destructive" role="alert">
                <Alert.Description>{form.formError}</Alert.Description>
              </Alert.Root>
            {/if}
            <fieldset class="m-0 flex flex-col gap-4 border-0 p-0">
              <legend class="mb-3 text-sm font-medium">Rules, up to {MOST_RULES}</legend>
              {#each rules as rule, index (index)}
                <Field.Group class="rounded-lg border p-4">
                  <Field.Field>
                    <Field.Label for="rule-title-{index}">Rule {index + 1}</Field.Label>
                    <Input id="rule-title-{index}" name="ruleTitle" maxlength={64} value={rule.title} />
                  </Field.Field>
                  <Field.Field>
                    <Field.Label for="rule-text-{index}">Details</Field.Label>
                    <Textarea id="rule-text-{index}" name="ruleText" maxlength={500} value={rule.text ?? ""} />
                  </Field.Field>
                </Field.Group>
              {/each}
              <p class="m-0 text-sm text-muted-foreground">Clear a rule's title to remove it.</p>
            </fieldset>
            <fieldset class="m-0 flex flex-col gap-4 border-0 p-0">
              <legend class="mb-3 text-sm font-medium">Questions, up to {MOST_QUESTIONS}</legend>
              {#each questions as question, index (index)}
                <Field.Field>
                  <Field.Label for="question-{index}">Question {index + 1}</Field.Label>
                  <Input id="question-{index}" name="question" maxlength={120} value={question} />
                </Field.Field>
              {/each}
              <p class="m-0 text-sm text-muted-foreground">Clear a question to remove it. Each answer is required.</p>
            </fieldset>
            <p role="status" class="text-sm">{form && "formSaved" in form ? "Request form saved." : ""}</p>
            <Button type="submit" class="self-start">Save request form</Button>
          </form>
        </Card.Content>
      </Card.Root>
    </div>
  {/key}
{/if}
