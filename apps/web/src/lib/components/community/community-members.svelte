<script lang="ts">
  // A community's members, for its members: each one's name, handle and description, and their role. A member may
  // change only those below them, and give only roles below their own (apps/api domains/community/roles.ts); the API
  // checks again. Plain forms, so it works with no script.
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { keepFocus } from "#lib/components/keep-focus.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";

  type Role = "member" | "moderator" | "admin" | "owner";
  type Shown = {
    readonly did: string;
    readonly role: Role;
    readonly name: string;
    readonly handle?: string | undefined;
    readonly description?: string | undefined;
    readonly avatar?: string | undefined;
  };

  let {
    community,
    name,
    members,
    count,
    viewer,
    viewerRole,
    error,
  }: {
    community: string;
    name: string;
    members: readonly Shown[];
    count: number;
    viewer: string;
    viewerRole: Role;
    error?: string | undefined;
  } = $props();

  const RANK: Record<Role, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };
  const LABEL: Record<Role, string> = { member: "Member", moderator: "Moderator", admin: "Admin", owner: "Owner" };
  const ROLES = ["member", "moderator", "admin"] as const;

  let query = $state("");
  let roleFilter = $state<"all" | Role>("all");
  const shown = $derived(
    members.filter(
      (m) =>
        (roleFilter === "all" || m.role === roleFilter) &&
        `${m.name} ${m.handle ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const above = (m: Shown) => m.did !== viewer && RANK[viewerRole] > RANK[m.role];
  const assignable = $derived(ROLES.filter((r) => RANK[r] < RANK[viewerRole]));
</script>

<section aria-labelledby="members-title" class="flex flex-col gap-4">
  <h2 id="members-title" class="text-xl font-semibold">Members <span class="text-muted-foreground">{count}</span></h2>
  <div class="flex flex-wrap items-center gap-3 rounded-md border p-3">
    <label class="sr-only" for="member-search">Search members</label>
    <Input id="member-search" type="search" placeholder="Search members…" bind:value={query} class="min-w-48 flex-1" />
    <label class="sr-only" for="member-role">Role</label>
    <NativeSelect.Root id="member-role" bind:value={roleFilter}>
      <NativeSelect.Option value="all">All roles</NativeSelect.Option>
      {#each ["owner", "admin", "moderator", "member"] as const as role (role)}
        <NativeSelect.Option value={role}>{LABEL[role]}</NativeSelect.Option>
      {/each}
    </NativeSelect.Root>
  </div>
  {#if error}
    <p role="alert" class="text-destructive text-sm">{error}</p>
  {/if}
  <ul class="flex flex-col">
    {#each shown as m (m.did)}
      <li class="flex items-start gap-3 border-b py-4 last:border-b-0">
        <MemberAvatar did={m.did} size={40} avatar={m.avatar ?? null} />
        <div class="min-w-0 flex-1">
          <a href={resolve("/(app)/@[actor=actor]", { actor: m.handle ?? m.did })} class="font-medium hover:underline"
            >{m.name}</a
          >
          {#if m.handle}<p class="text-muted-foreground font-mono text-xs">@{m.handle}</p>{/if}
          {#if m.description}<p class="text-sm [overflow-wrap:anywhere]">{m.description}</p>{/if}
        </div>
        <div class="flex shrink-0 flex-col items-end gap-2">
          <span class="text-muted-foreground text-xs">{LABEL[m.role]}</span>
          {#if above(m)}
            <form method="POST" action="?/member" use:enhance={keepFocus} class="flex items-center gap-2">
              <input type="hidden" name="community" value={community} />
              <input type="hidden" name="did" value={m.did} />
              {#if assignable.length > 1}
                <label class="sr-only" for="role-{m.did}">Role for {m.name}</label>
                <NativeSelect.Root id="role-{m.did}" name="role" value={m.role} size="sm">
                  {#each assignable as role (role)}
                    <NativeSelect.Option value={role}>{LABEL[role]}</NativeSelect.Option>
                  {/each}
                </NativeSelect.Root>
                <Button type="submit" variant="outline" size="sm"
                  >Save<span class="sr-only"> role for {m.name}</span></Button
                >
              {/if}
              <Button type="submit" name="role" value="remove" variant="ghost" size="sm"
                >Remove<span class="sr-only"> {m.name} from {name}</span></Button
              >
            </form>
          {/if}
        </div>
      </li>
    {:else}
      <li class="text-muted-foreground py-4 text-sm">No member matches.</li>
    {/each}
  </ul>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-muted-foreground text-xs">Member identities are visible to members of this community.</p>
    {#if viewerRole !== "owner"}
      <form method="POST" action="?/member" use:enhance={keepFocus}>
        <input type="hidden" name="community" value={community} />
        <input type="hidden" name="did" value={viewer} />
        <Button type="submit" name="role" value="remove" variant="outline" size="sm">Leave {name}</Button>
      </form>
    {/if}
  </div>
</section>
