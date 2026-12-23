<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import { settingsTitle } from "#lib/shell/settings.ts";
  // Settings › Blocked and muted: the accounts the member blocked or muted, each with a plain form to lift it, so it
  // works with no script. Only the member sees these lists.
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { focus, keepFocus } from "#lib/components/keep-focus.ts";
  import { hasName, profileName, profilePath } from "#lib/profile/path.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const sections = $derived([
    { which: "block", title: "Blocked", empty: "You haven't blocked anyone.", people: data.blocked },
    { which: "mute", title: "Muted", empty: "You haven't muted anyone.", people: data.muted },
  ] as const);
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/blocked")}</title></svelte:head>

<Card.Root class="w-full" role="region" aria-labelledby="blocked-title">
  <Card.Header>
    <Card.Title><h2 id="blocked-title">People you manage</h2></Card.Title>
    <Card.Description>
      Only you see these lists. People you block can't send you requests or see your pages for followers, friends or
      close friends. People you mute are only hidden from you.
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-6">
    {#each sections as section (section.which)}
      <section aria-labelledby="{section.which}-title" class="flex flex-col gap-2">
        <h3 id="{section.which}-title" class="font-medium">{section.title}</h3>
        {#if section.people.length === 0}
          <p class="text-muted-foreground text-sm">{section.empty}</p>
        {:else}
          <ul class="flex flex-col divide-y">
            {#each section.people as person (person.did)}
              {@const name = profileName(person)}
              <li class="flex items-center justify-between gap-4 py-3">
                <a
                  href={resolve("/(app)/@[actor=actor]", { actor: profilePath(person).slice(2) })}
                  class="flex min-w-0 flex-col"
                >
                  <span dir="auto" class="truncate">{name}<OfficialBadge did={person.did} /></span>
                  {#if (person.handle ?? person.lastHandle) && hasName(person)}
                    <span class="text-muted-foreground truncate text-sm">@{person.handle ?? person.lastHandle}</span>
                  {/if}
                </a>
                <form method="POST" autocomplete="off" action={asOpened("?/lift")} use:enhance={keepFocus}>
                  <input type="hidden" name="did" value={person.did} />
                  <input type="hidden" name="which" value={section.which} />
                  <input type="hidden" name="name" value={name} />
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    aria-label="{section.which === 'block' ? 'Unblock' : 'Unmute'} {name}"
                  >
                    {section.which === "block" ? "Unblock" : "Unmute"}
                  </Button>
                </form>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/each}
    {#if form?.error}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
        ><Alert.Description>{form.error}</Alert.Description></Alert.Root
      >{/if}
    <!-- Always on the page, so the change is read out. -->
    <p role="status">{form && "lifted" in form ? form.lifted : ""}</p>
  </Card.Content>
</Card.Root>
