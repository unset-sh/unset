<!--
  The report form for an account, a card or a picture, with no script: one plain form, and a thank-you in its place
  once sent. A signed-in member reports as themselves, so it asks no address, and
  the form is taken only from whoever it was drawn for: that member, or nobody signed in.
-->
<script lang="ts">
  import { pending } from "#lib/components/pending.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { asOpened } from "#lib/shell/opened-for.ts";
  import ReportFields from "#lib/report/report-fields.svelte";
  import Wordmark from "#lib/components/wordmark.svelte";
  import { CYBERTIP } from "#lib/profile/report.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const what = $derived(
    data.subject.includes("/sh.unset.embed.image/")
      ? "this picture"
      : data.subject.includes("/sh.unset.card/")
        ? "this card"
        : data.subject.startsWith("at://")
          ? "this item"
          : "this account",
  );
  const action = $derived(asOpened(`?${new URLSearchParams({ subject: data.subject, from: data.back }).toString()}`));
</script>

<svelte:head><title>Report · unset</title><meta name="robots" content="noindex" /></svelte:head>

<main class="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-4 px-4 py-8">
  <Wordmark class="self-center" />
  <Card.Root class="w-full" role="region" aria-labelledby="report-title">
    <Card.Header>
      <Card.Title><h1 id="report-title">Report {what}</h1></Card.Title>
      <Card.Description>
        unset's moderators review every report. The person you report isn't told who reported them.
      </Card.Description>
    </Card.Header>
    {#if form && "reported" in form}
      <Card.Content class="flex flex-col gap-3">
        <p role="status">Thanks. Your report was sent to unset's moderators.</p>
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the checked path the reporter came from -->
        <p><a data-role="text-link" href={data.back}>Go back</a></p>
        {#if form.childSafety}
          <p class="text-sm">
            If a child is in danger right now, call 911. You can also report to
            <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- Cybertip.ca, another site -->
            <a class="underline" href={CYBERTIP} target="_blank" rel="noopener noreferrer">Cybertip.ca</a>.
          </p>
        {/if}
      </Card.Content>
    {:else}
      <form {@attach pending} method="POST" autocomplete="off" {action}>
        <input type="hidden" name="subject" value={data.subject} />
        <Card.Content class="flex flex-col gap-4">
          <p class="text-muted-foreground m-0 text-xs break-all">{data.subject}</p>
          <ReportFields prefix="report" maxDetails={1500} error={form && "error" in form ? form.error : undefined}>
            {#if !data.signedIn}
              <Field.Field>
                <Field.Label for="report-contact">Your email (optional)</Field.Label>
                <Input id="report-contact" name="contact" type="email" maxlength={254} autocomplete="email" />
                <Field.Description>Only if you want moderators to be able to reach you about it.</Field.Description>
              </Field.Field>
            {/if}
          </ReportFields>
        </Card.Content>
        <Card.Footer class="mt-4 flex flex-wrap gap-2">
          {#if !(form && "refused" in form && form.refused)}<Button type="submit">Send report</Button>{/if}
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the checked path the reporter came from -->
          <Button href={data.back} variant="outline">Cancel</Button>
        </Card.Footer>
      </form>
    {/if}
  </Card.Root>
</main>
