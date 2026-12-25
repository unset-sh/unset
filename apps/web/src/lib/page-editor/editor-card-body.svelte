<script lang="ts">
  import type { CardSize, Surface } from "@unset-sh/card-grid";
  import type { OwnedBody } from "#lib/card-board/cards.ts";
  import type { ItemContent } from "#lib/card-board/content.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import type { WordsActions } from "#lib/components/markdown-body/index.ts";
  import { TextCard } from "#lib/components/text-card/index.ts";
  import ArticleBody from "../components/cards/article-body.svelte";
  import EmbedBody from "../components/cards/embed-body.svelte";
  import ContactBody from "../components/cards/contact-body.svelte";
  import type { ItemEditor } from "#lib/components/cards/item-editor.ts";
  import LinksBody from "../components/cards/links-body.svelte";
  import PicturesBody from "../components/cards/pictures-body.svelte";
  import ProfileCard from "../components/cards/profile-card.svelte";
  import ProjectsBody from "../components/cards/projects-body.svelte";
  import { cardName } from "#lib/components/cards/registry.ts";
  import SkillsBody from "../components/cards/skills-body.svelte";

  let {
    card,
    content,
    surface,
    label,
    size,
    owner,
    value = $bindable(),
    actions = $bindable(),
    editorOf,
  }: {
    card: OwnedBody;
    content: ItemContent | null;
    surface: Surface;
    label: string;
    size: CardSize;
    owner: string;
    value: string;
    actions: WordsActions | null | undefined;
    editorOf: <C extends ItemContent>(content: C) => ItemEditor<C>;
  } = $props();
</script>

<!-- Labels taken off leave `content` without the field, so `card`'s stay until the save: a picture hidden from this
     viewer is not asked for by unmarking it. -->
{#if card.kind === "text"}
  <TextCard bind:value bind:actions {surface} {label} placeholder="Write…" />
{:else if card.kind === "unknown"}
  <!-- Another app's card, or one that breaks unset's rules: the editor can only move, size or delete it. -->
  <Card.Root data-surface={surface}>
    <Empty.Root>
      <Empty.Header>
        <Empty.Media variant="icon"><Icon name="apps" /></Empty.Media>
        <Empty.Title>{cardName(card.kind)}</Empty.Title>
        <Empty.Description>unset can't show it. You can move, resize or delete it here.</Empty.Description>
      </Empty.Header>
    </Empty.Root>
  </Card.Root>
{:else if card.kind === "links" && content?.kind === "links"}
  <!-- Its links open their forms here, so it is not inert. -->
  <Card.Root data-surface={surface}>
    <LinksBody card={{ ...card, ...content }} {label} {size} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "contact" && content?.kind === "contact"}
  <!-- Its buttons open their forms here, so it is not inert. -->
  <Card.Root data-surface={surface}>
    <ContactBody card={{ ...card, ...content }} {label} {size} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "skills" && content?.kind === "skills"}
  <!-- Its skills open their forms here, so it is not inert. -->
  <Card.Root data-surface={surface}>
    <SkillsBody card={{ ...card, ...content }} {label} {size} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "projects" && content?.kind === "projects"}
  <!-- Its projects open their forms here, so it is not inert. -->
  <Card.Root data-surface={surface}>
    <ProjectsBody card={{ ...card, ...content }} {label} {owner} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "pictures" && content?.kind === "pictures"}
  <!-- Its pictures open their forms here, so it is not inert. It runs to its edge, as ProfileCard draws it. -->
  <Card.Root data-surface={surface} data-bleed>
    <PicturesBody card={{ ...card, ...content }} {label} {owner} {size} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "article" && content?.kind === "article"}
  <!-- Its title opens its form here, so it is not inert. -->
  <Card.Root data-surface={surface}>
    <ArticleBody card={{ ...card, ...content }} {label} {owner} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "embed" && content?.kind === "embed"}
  <!-- Its title opens its form here, so it is not inert. It runs to its edge, as ProfileCard draws it. -->
  <Card.Root data-surface={surface} data-bleed>
    <EmbedBody card={{ ...card, ...content }} {label} editor={editorOf(content)} />
  </Card.Root>
{:else if card.kind === "code" && content?.kind === "code"}
  <!-- Drawn as it stands now, inert: its form opens from its menu or Enter on its cell (CodeDialog). -->
  <ProfileCard card={{ ...card, ...content }} {label} {size} {owner} {surface} editing />
{:else}
  <!-- Drawn as the public page draws it, inert, until its items can be edited here. -->
  <ProfileCard {card} {label} {size} {owner} {surface} editing />
{/if}
