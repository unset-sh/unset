<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  // The member's profile, with no script: who they are, and a form to change their display name and description.
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import LeaveUnsaved from "#lib/components/confirm/leave-unsaved.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Separator } from "@unset-sh/ui/components/ui/separator/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import { PROFILE_LIMITS } from "#lib/profile-limits.ts";
  import { applyAction, deserialize } from "$app/forms";
  import { offerSave, signOut } from "#lib/shell/unsaved.ts";
  import type { Attachment } from "svelte/attachments";
  import { openedVersion } from "#lib/opened-version.svelte.ts";
  import NewerProfile from "#lib/profile/newer-profile.svelte";
  import { sameWords } from "#lib/profile/opened-words.ts";
  import type { OpenedProfile } from "#lib/server/opened-profile.ts";
  import { untrack } from "svelte";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  const showForm = $derived(data.profile !== null || form?.values !== undefined);
  /** The field a refused save was about, or null when the refusal is about the whole form. */
  const field = $derived(form?.field ?? null);
  const nameError = $derived(form?.refused?.displayName ?? (field === "displayName" ? error : null));
  const descriptionError = $derived(form?.refused?.description ?? (field === "description" ? error : null));
  const formError = $derived(field === null ? error : null);
  // A save reloads the page, so focus moves to the refused field or the notice.
  const focus: Attachment<HTMLElement> = (node) => node.focus();

  // Leaving with typed but unsaved words asks first, as the page editor does; saving is a plain POST, so it is let go.
  // What a refused save gave back is as unsaved as words just typed.
  let edited = $state(untrack(() => form?.values !== undefined));
  let saving = false;
  const unsaved = () => edited && !saving && !signOut.leaving;

  /** The profile the form was opened on, whose version its save names. */
  const opened = openedVersion<OpenedProfile>({
    read: () => data.profile,
    first: untrack(() => form?.current ?? form?.opened ?? null),
    unsaved: () => edited,
    same: sameWords,
  });

  let profileForm = $state<HTMLFormElement>();
  /** Sign out's save: the form's own action, without leaving the page, which shows a refusal as a save would. */
  async function saveNow(): Promise<boolean> {
    if (profileForm === undefined) return false;
    const response = await fetch(profileForm.action, {
      method: "POST",
      body: new FormData(profileForm),
      headers: { "x-sveltekit-action": "true" },
    }).catch(() => null);
    const result = response === null ? null : deserialize(await response.text());
    if (result?.type === "success") return true;
    if (result !== null) await applyAction(result);
    // Nothing reloaded the page, so what the profile has now comes with the refusal.
    if (form?.current !== undefined) opened.current = form.current;
    return false;
  }
  $effect(() => (edited ? offerSave(saveNow) : undefined));
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/profile")}</title></svelte:head>

<LeaveUnsaved {unsaved} />

<Card.Root class="w-full" role="region" aria-labelledby="profile-title">
  <Card.Header>
    <Card.Title><h2 id="profile-title">{data.profile?.displayName ?? "Name and picture"}</h2></Card.Title>
    {#if data.profile !== null}
      <Card.Description>
        {#if data.profile.handle !== undefined}@{data.profile.handle}{:else}Your handle could not be confirmed.{/if}
      </Card.Description>
    {/if}
  </Card.Header>
  <Card.Content>
    {#if showForm}
      {#if data.profile !== null}
        <div class="mb-4 flex items-center gap-4">
          <span class="relative flex shrink-0 rounded-xl">
            <MemberAvatar did={data.profile.did} size={64} avatar={data.profile.avatar ?? null} />
          </span>
          <AvatarPicker chosen={data.profile.avatar !== undefined} version={data.profile.cid} />
        </div>
        <p class="break-all text-sm">{data.profile.did}</p>
        <Separator class="my-6" />
      {/if}
      <form
        method="POST"
        autocomplete="off"
        action={asOpened("")}
        id="profile-form"
        bind:this={profileForm}
        oninput={() => (edited = true)}
        onsubmit={() => (saving = true)}
      >
        <input type="hidden" name="displayNameWas" value={opened.current?.displayName ?? ""} />
        <input type="hidden" name="descriptionWas" value={opened.current?.description ?? ""} />
        {#if opened.current !== null && opened.current.cid !== null}
          <input type="hidden" name="cidWas" value={opened.current.cid} />
        {/if}
        <Field.Group>
          <Field.Field data-invalid={nameError !== null ? true : undefined}>
            <Field.Label for="displayName">Display name</Field.Label>
            <Input
              id="displayName"
              name="displayName"
              type="text"
              value={form?.values?.displayName ?? opened.current?.displayName ?? ""}
              maxlength={PROFILE_LIMITS.displayName.units}
              {@attach field === "displayName" ? focus : undefined}
              autocomplete="off"
              aria-invalid={nameError !== null ? true : undefined}
              aria-describedby={nameError !== null ? "name-hint name-error" : "name-hint"}
            />
            <Field.Description id="name-hint"
              >Up to {PROFILE_LIMITS.displayName.graphemes} characters. Leave it empty to show your handle instead.</Field.Description
            >
            {#if nameError !== null}<Field.Error id="name-error">{nameError}</Field.Error>{/if}
          </Field.Field>
          <Field.Field data-invalid={descriptionError !== null ? true : undefined}>
            <Field.Label for="description">Description</Field.Label>
            <Textarea
              id="description"
              name="description"
              value={form?.values?.description ?? opened.current?.description ?? ""}
              maxlength={PROFILE_LIMITS.description.units}
              {@attach field === "description" ? focus : undefined}
              rows={4}
              aria-invalid={descriptionError !== null ? true : undefined}
              aria-describedby={descriptionError !== null ? "description-hint description-error" : "description-hint"}
            />
            <Field.Description id="description-hint"
              >Up to {PROFILE_LIMITS.description.graphemes} characters. Line breaks are kept.</Field.Description
            >
            {#if descriptionError !== null}<Field.Error id="description-error">{descriptionError}</Field.Error>{/if}
          </Field.Field>
          {#if formError !== null}<Alert.Root variant="destructive" tabindex={-1} {@attach focus}
              ><Alert.Description>
                <p>{formError}</p>
                {#if form?.current}<NewerProfile
                    profile={form.current}
                    href={resolve("/(app)/settings/profile")}
                    onuse={() => (edited = false)}
                  />{/if}
              </Alert.Description></Alert.Root
            >{/if}
          {#if form?.saved}<p role="status" tabindex="-1" {@attach focus}>Saved.</p>{/if}
        </Field.Group>
      </form>
    {:else}
      <LoadProblem title="Your profile couldn't be loaded" />
    {/if}
  </Card.Content>
  <Card.Footer>
    {#if showForm}<Button type="submit" form="profile-form">Save</Button>{/if}
  </Card.Footer>
</Card.Root>
