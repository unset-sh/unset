<script lang="ts">
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import type { PageProps } from "./$types";

  let { form }: PageProps = $props();
  const values = $derived(form && "values" in form ? form.values : undefined);
</script>

<svelte:head><title>Start a community · Unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-xl" role="region" aria-labelledby="community-title">
  <Card.Header>
    <Card.Title><h1 id="community-title">Start a community</h1></Card.Title>
    <Card.Description>A community has its own address and members. You start it, so you run it.</Card.Description>
  </Card.Header>
  <Card.Content>
    {#if form && "founded" in form}
      <Alert.Root role="status">
        <Alert.Title>{form.founded.displayName} is ready</Alert.Title>
        <Alert.Description>Its address is @{form.founded.handle}.</Alert.Description>
      </Alert.Root>
    {:else}
      <form method="POST" class="flex flex-col gap-6">
        {#if form?.error}
          <Alert.Root variant="destructive" role="alert">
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
              value={values?.name ?? ""}
            />
            <Field.Description id="community-address-hint"
              >Lowercase letters, numbers and hyphens. It becomes the community's handle.</Field.Description
            >
          </Field.Field>
          <Field.Field>
            <Field.Label for="community-description">Description</Field.Label>
            <Textarea id="community-description" name="description" maxlength={300} value={values?.description ?? ""} />
          </Field.Field>
        </Field.Group>
        <Button type="submit" class="self-start">Start community</Button>
      </form>
    {/if}
  </Card.Content>
</Card.Root>
