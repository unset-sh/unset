<!--
  Settings › Account's "New member limits" card: what a limited member cannot do yet, today's use of each allowance,
  and the ways to lift the limits early, each marked met or not, with where to meet it.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import type { Trust } from "#lib/server/accounts/index.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";

  let { trust }: { trust: Extract<Trust, { limited: true }> } = $props();

  const liftsOn = $derived(
    trust.liftsAt === undefined
      ? null
      : new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(new Date(trust.liftsAt)),
  );
  const intro = $derived.by(() => {
    if (trust.reason === "moderator") return "A moderator limited your account. Only a moderator can lift the limits.";
    if (trust.reason === "reported")
      return "Your account was reported, so the limits stay until you meet the ways below. Your page no longer counts as one.";
    return liftsOn === null
      ? "New accounts start with a few limits, to keep spam away."
      : `New accounts start with a few limits, to keep spam away. They lift by themselves on ${liftsOn}, unless your account is reported.`;
  });
  const allowances = $derived([
    { label: "Follows today", ...trust.today.follow },
    { label: "Friend requests today", ...trust.today.friend },
    { label: "Picture uploads today", ...trust.today.upload },
  ]);
  const ways = $derived([
    {
      met: trust.ways.strongSignIn,
      text: "Add a passkey or an authenticator app",
      to: "security",
    },
    {
      met: trust.ways.networkHistory,
      text: "Have a Bluesky account with some history: a few months old, with posts and followers",
    },
    { met: trust.ways.friend, text: "Be friends with a member who is no longer new" },
    ...(trust.reason === "reported"
      ? []
      : [
          {
            met: trust.ways.filledPage,
            text: "Publish your page with a name, a description and a card",
            to: "profile",
          },
        ]),
  ]);
  const term = "font-mono text-xs leading-6 tracking-wider text-muted-foreground uppercase";
</script>

<Card.Root role="region" aria-labelledby="limits-title">
  <Card.Header>
    <Card.Title><h2 id="limits-title">New member limits</h2></Card.Title>
    <Card.Description>{intro}</Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-6 text-sm">
    <div>
      <h3 class={term}>Until then</h3>
      <ul class="mt-1 list-disc ps-5">
        {#each allowances as allowance (allowance.label)}
          <li>
            {allowance.label}: {allowance.used === null
              ? `unknown right now (up to ${allowance.limit} a day)`
              : `${allowance.used} of ${allowance.limit}`}
          </li>
        {/each}
        <li>New conversations only with people who follow you</li>
        <li>No founding a community</li>
      </ul>
    </div>
    {#if trust.reason !== "moderator"}
      <div>
        <h3 class={term}>Lift them early</h3>
        <p class="m-0 mt-1 text-muted-foreground">Any {trust.waysNeeded} of these lift the limits.</p>
        <ul class="mt-2 flex flex-col gap-2">
          {#each ways as way (way.text)}
            <li class="flex items-start gap-2">
              <span class={way.met ? "text-foreground" : "text-muted-foreground"}>
                <Icon name={way.met ? "tabler:circle-check" : "tabler:circle"} size={16} />
              </span>
              <span>
                {#if way.to !== undefined && !way.met}<a
                    class="underline underline-offset-4"
                    href={way.to === "security"
                      ? resolve("/(app)/settings/security")
                      : resolve("/(app)/settings/profile")}>{way.text}</a
                  >{:else}{way.text}{/if}<span class="sr-only">{way.met ? " (done)" : " (not yet)"}</span>
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </Card.Content>
</Card.Root>
