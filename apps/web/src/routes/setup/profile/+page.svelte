<script lang="ts">
  // Setup › Profile: a picture, a name and a short bio. Saving goes on to the privacy page; a refused save keeps what
  // the member typed and puts focus on what needs fixing. The picture is saved by its own editor as soon as it is chosen.
  import { asOpened } from "#lib/shell/opened-for.ts";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import SetupPage from "#lib/setup/setup-page.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Textarea } from "@unset-sh/ui/components/ui/textarea/index.js";
  import { PROFILE_LIMITS } from "#lib/profile-limits.ts";
  import { resolve } from "$app/paths";
  import type { Attachment } from "svelte/attachments";
  import { openedVersion } from "#lib/opened-version.svelte.ts";
  import NewerProfile from "#lib/profile/newer-profile.svelte";
  import type { OpenedProfile } from "#lib/server/opened-profile.ts";
  import { untrack } from "svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form?.error ?? data.error);
  /** A profile that could not be read has no form: an empty one would look like a member without a profile. */
  const showForm = $derived(data.profile !== null || form?.values !== undefined);
  const field = $derived(form?.field ?? null);
  const nameError = $derived(field === "displayName" ? error : null);
  const descriptionError = $derived(field === "description" ? error : null);
  const formError = $derived(field === null ? error : null);
  const focus: Attachment<HTMLElement> = (node) => node.focus();
  let edited = $state(false);
  /** The profile the form was opened on, whose version its save names. */
  const opened = openedVersion<OpenedProfile>({
    read: () => data.profile,
    first: untrack(() => form?.current ?? form?.opened ?? null),
    unsaved: () => edited || form?.values !== undefined,
    same: (one, other) => one.displayName === other.displayName && one.description === other.description,
  });
</script>

<SetupPage
  eyebrow="Your page"
  step="profile"
  title={form?.error ? "Your page didn't save" : "Introduce yourself"}
  description={form?.error
    ? "Your changes are still here and your saved page is unchanged. Please try again."
    : "Add a name and a little about yourself. Your name, picture and bio are public on the network."}
>
  {#if data.profile !== null}
    <div class="flex items-center gap-4">
      <MemberAvatar did={data.profile.did} size={64} avatar={data.profile.avatar ?? null} />
      <AvatarPicker chosen={data.profile.avatar !== undefined} version={data.profile.cid} />
    </div>
  {/if}
  {#if showForm}
    <form method="POST" autocomplete="off" action={asOpened("")} id="profile-form" oninput={() => (edited = true)}>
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
            required
            class="h-12"
            value={form?.values?.displayName ?? opened.current?.displayName ?? ""}
            maxlength={PROFILE_LIMITS.displayName.units}
            {@attach nameError !== null ? focus : undefined}
            autocomplete="off"
            aria-invalid={nameError !== null ? true : undefined}
            aria-describedby={nameError !== null ? "name-error" : undefined}
          />
          {#if nameError !== null}<Field.Error id="name-error">{nameError}</Field.Error>{/if}
        </Field.Field>
        <Field.Field data-invalid={descriptionError !== null ? true : undefined}>
          <Field.Label for="description">Short bio</Field.Label>
          <Textarea
            id="description"
            name="description"
            rows={3}
            value={form?.values?.description ?? opened.current?.description ?? ""}
            maxlength={PROFILE_LIMITS.description.units}
            {@attach descriptionError !== null ? focus : undefined}
            aria-invalid={descriptionError !== null ? true : undefined}
            aria-describedby={descriptionError !== null ? "description-error" : "description-hint"}
          />
          <Field.Description id="description-hint">Optional.</Field.Description>
          {#if descriptionError !== null}<Field.Error id="description-error">{descriptionError}</Field.Error>{/if}
        </Field.Field>
        {#if formError !== null}
          <Alert.Root variant="destructive" role="alert" tabindex={-1} {@attach focus}>
            <Alert.Description>
              <p>{formError}</p>
              {#if form?.current}<NewerProfile profile={form.current} href={resolve("/setup/profile")} />{/if}
            </Alert.Description>
          </Alert.Root>
        {/if}
      </Field.Group>
    </form>
  {:else}
    <LoadProblem title="Your profile couldn't be loaded" />
  {/if}
  {#snippet actions()}
    {#if showForm}<Button type="submit" form="profile-form" class="h-12">Save and continue</Button>{/if}
    <Button href={resolve("/setup")} variant="ghost" class="h-12">Back</Button>
  {/snippet}
</SetupPage>
