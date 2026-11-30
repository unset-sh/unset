<script lang="ts">
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Separator } from "#lib/components/ui/separator/index.js";
</script>

<svelte:head><title>Card designs · Unset</title></svelte:head>

<main class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
  <header class="flex items-center gap-4">
    <span
      class="bg-muted text-muted-foreground flex size-16 items-center justify-center rounded-xl text-xl font-medium"
      aria-hidden="true">A</span
    >
    <div class="flex min-w-0 flex-col gap-1">
      <h1 class="text-2xl font-medium">Ada Mercer</h1>
      <p class="text-muted-foreground text-sm">ada.example.com</p>
    </div>
  </header>
  <p class="max-w-prose text-sm leading-relaxed">
    I photograph shorelines and keep the frames I return to. The rest of the page is the work, not the biography.
  </p>
  <p class="text-muted-foreground text-sm"><code>did:plc:ada</code></p>

  <div class="grid items-start gap-4 md:grid-cols-2">
    <Card.Root>
      <Card.Header>
        <Card.Title><h2>Pictures</h2></Card.Title>
        <Card.Description>Three frames from the library.</Card.Description>
      </Card.Header>
      <Card.Content>
        <div class="flex gap-2">
          <figure class="flex min-w-0 flex-1 flex-col gap-2">
            <div class="bg-muted aspect-video rounded-lg"></div>
            <figcaption class="text-muted-foreground text-xs">Shore · 16:9</figcaption>
          </figure>
          <div class="flex w-24 shrink-0 flex-col gap-2">
            <figure class="flex flex-col gap-2">
              <div class="bg-muted aspect-square rounded-lg"></div>
              <figcaption class="text-muted-foreground text-xs">Pier · 1:1</figcaption>
            </figure>
            <figure class="flex flex-col gap-2">
              <div class="bg-muted aspect-[9/16] rounded-lg"></div>
              <figcaption class="text-muted-foreground text-xs">Dusk · 9:16</figcaption>
            </figure>
          </div>
        </div>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header>
        <Card.Title><h2>Selected</h2></Card.Title>
        <Card.Description>Projects, writing, talks.</Card.Description>
      </Card.Header>
      <Card.Content class="flex flex-col gap-4">
        <div class="flex flex-col gap-1">
          <p class="text-muted-foreground text-xs">2024</p>
          <p class="font-medium">Atlas of Edges</p>
          <p class="text-muted-foreground text-sm">A year of headlands, printed small.</p>
        </div>
        <Separator />
        <div class="flex flex-col gap-1">
          <p class="text-muted-foreground text-xs">2023</p>
          <p class="font-medium">Night Ferry</p>
          <p class="text-muted-foreground text-sm">Crossings after the light goes.</p>
        </div>
      </Card.Content>
    </Card.Root>
  </div>

  <div class="grid items-start gap-4 md:grid-cols-2">
    <Card.Root>
      <Card.Header>
        <Card.Title><h2>Elsewhere</h2></Card.Title>
        <Card.Description>Places this work also lives.</Card.Description>
      </Card.Header>
      <Card.Content class="flex flex-col gap-3">
        <div class="flex items-baseline gap-4">
          <p class="w-20 shrink-0 font-medium">Site</p>
          <p class="text-muted-foreground truncate text-sm">studio.example</p>
        </div>
        <Separator />
        <div class="flex items-baseline gap-4">
          <p class="w-20 shrink-0 font-medium">Bluesky</p>
          <p class="text-muted-foreground truncate text-sm">@ada.example</p>
        </div>
        <Separator />
        <div class="flex items-baseline gap-4">
          <p class="w-20 shrink-0 font-medium">Prints</p>
          <p class="text-muted-foreground truncate text-sm">shop.example</p>
        </div>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header>
        <Card.Title><h2>A day on the coast</h2></Card.Title>
        <Card.Description>Or a print from the archive.</Card.Description>
      </Card.Header>
      <Card.Content>
        <p class="text-muted-foreground text-sm">The first button is the one that matters. The second stays quiet.</p>
      </Card.Content>
      <Card.Footer class="gap-2">
        <Button>Book a call</Button>
        <Button variant="outline">Write</Button>
      </Card.Footer>
    </Card.Root>
  </div>
</main>
