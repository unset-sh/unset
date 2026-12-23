<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { focus } from "#lib/components/keep-focus.ts";
  import { pending } from "#lib/components/pending.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import JoinPolicyFields from "../join-policy-fields.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const values = $derived(form && "values" in form ? form.values : undefined);
  // svelte-ignore state_referenced_locally
  let address = $state(values?.name ?? "");
  /** The form is on its way; the browser may bring the page back as it left it, so showing it again clears this. */
  let starting = $state(false);
  const handle = $derived(`${address.trim().toLowerCase() || "name"}${data.handleDomain ?? ""}`);
</script>

<svelte:window onpageshow={() => (starting = false)} />

<svelte:head><title>Start a community · unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-xl" role="region" aria-labelledby="community-title">
  <Card.Header>
    <Card.Title><h1 id="community-title">Start a community</h1></Card.Title>
    <Card.Description>A community has its own address and members. You start it, so you run it.</Card.Description>
  </Card.Header>
  <Card.Content>
    <form
      {@attach pending}
      method="POST"
      autocomplete="off"
      action={asOpened("")}
      class="flex flex-col gap-6"
      onsubmit={() => (starting = true)}
    >
      {#if form?.error}
        <Alert.Root variant="destructive" role="alert" tabindex={-1} {@attach focus}>
          <Alert.Description>{form.error}</Alert.Description>
        </Alert.Root>
      {/if}
      <Field.Group>
        <Field.Field>
          <Field.Label for="community-name">Name</Field.Label>
          <Input id="community-name" name="displayName" required maxlength={64} value={values?.displayName ?? ""} />
        </Field.Field>
        <Field.Field>
          <Field.Label for="community-address">Address</Field.Label>
          <Input
            id="community-address"
            name="name"
            required
            maxlength={63}
            pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
            autocapitalize="none"
            autocomplete="off"
            spellcheck={false}
            aria-describedby="community-address-hint"
            bind:value={address}
          />
          <Field.Description id="community-address-hint">
            Lowercase letters, numbers and hyphens. It becomes the community's handle{#if data.handleDomain !== null}:
              <span class="font-mono text-foreground">@{handle}</span>{:else}.{/if}
          </Field.Description>
        </Field.Field>
        <Field.Field>
          <Field.Label for="community-description">Description</Field.Label>
          <Textarea id="community-description" name="description" maxlength={300} value={values?.description ?? ""} />
        </Field.Field>
      </Field.Group>
      <JoinPolicyFields current={values?.joinPolicy ?? "open"} />
      <p class="-mt-3 text-sm text-muted-foreground">Admins can change this later in the community's settings.</p>
      <div class="flex flex-wrap items-center gap-3">
        <Button type="submit">Start community</Button>
        <p role="status" class="text-sm">{starting ? "Starting community…" : ""}</p>
      </div>
    </form>
  </Card.Content>
</Card.Root>
