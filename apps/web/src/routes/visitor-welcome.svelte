<!--
  The public page a visitor sees at /. It has no form, asks nothing of the API and shows the same without script.
  The mountains are decoration: a still of the design's dot pattern, one file per theme and screen, drawn in brand's ink
  on a clear ground. They hang from the introduction, so wrapped or enlarged text pushes them down instead of
  running over them.
-->
<script lang="ts">
  import { resolve } from "$app/paths";
  import Logo from "#lib/components/logo.svelte";
  import { HEADLINE, SENTENCE } from "#lib/components/welcome/introduction.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
</script>

<div class="page">
  <a class="skip" href="#main">Skip to content</a>
  <header>
    <a class="home" href={resolve("/")} aria-current="page" data-sveltekit-reload><Logo /></a>
    <a class="quiet" href="https://github.com/unset-sh/unset"
      ><Icon class="mark" name="tabler:brand-github" size={24} label="GitHub" /></a
    >
  </header>

  <main id="main" tabindex="-1">
    <h1>{HEADLINE}</h1>
    <p>{SENTENCE}</p>
    <Button class="min-w-32" href={resolve("/login")} data-sveltekit-reload variant="outline" size="lg">Sign in</Button>
    <div class="mountains" aria-hidden="true"></div>
  </main>

  <footer>
    <p>In development</p>
    <a class="quiet" href={resolve("/legal/[document=legal]", { document: "privacy" })} data-sveltekit-reload>Privacy</a
    >
  </footer>
</div>

<style>
  .page {
    --day: url("../lib/components/welcome/mountains/phone-2x-light.webp");
    --night: url("../lib/components/welcome/mountains/phone-2x-dark.webp");
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    min-height: 100svh;
    padding: var(--space-6);
    overflow: clip;
    background: var(--ground);
    color: var(--ink);
  }

  header,
  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--ink-muted);
  }

  /* The footer's text stays readable over the mountains. */
  footer::before {
    content: "";
    position: absolute;
    inset: auto 0 0;
    z-index: -1;
    height: 8rem;
    background: linear-gradient(transparent, color-mix(in srgb, var(--ground) 96%, transparent) 60%, var(--ground));
  }

  .home,
  .quiet {
    display: inline-flex;
    align-items: center;
    min-width: 2.75rem;
    min-height: 2.75rem;
  }

  .quiet {
    justify-content: flex-end;
    font-weight: var(--font-weight-medium);
    color: var(--ink-muted);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }

  /* The drawing ends 3px inside its box: out by that much, its edge lines up with the footer's link. */
  .quiet :global(.mark) {
    margin-right: -0.1875rem;
  }

  .quiet:hover {
    color: var(--ink);
  }

  .home:focus-visible,
  .quiet:focus-visible {
    outline: var(--focus-width) solid var(--ring);
    outline-offset: var(--focus-offset);
  }

  .skip {
    position: absolute;
    inset-block-start: var(--space-4);
    inset-inline-start: var(--space-4);
    z-index: 1;
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius);
    background: var(--ink);
    color: var(--ground);
  }

  .skip:not(:focus) {
    transform: translateY(calc(-100% - var(--space-6)));
  }

  main {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-4);
    /* Out to the page's edges, which the mountains reach. */
    margin: 5rem calc(var(--space-6) * -1) auto;
    padding-inline: var(--space-6);
    text-align: center;
    outline: none;
  }

  /* Sky under the introduction on a short screen. */
  footer {
    margin-top: 10rem;
  }

  h1 {
    margin: 0;
    /* Narrow enough to take two lines, of about the same length. */
    max-width: 10em;
    text-wrap: balance;
    font: var(--font-weight-medium) 2.5rem / 1.2 var(--font-heading);
    letter-spacing: -0.02em;
  }

  main p {
    margin: 0 0 var(--space-2);
    max-width: 37.5rem;
    line-height: 1.5rem;
    color: var(--ink-muted);
    text-wrap: pretty;
  }

  .mountains {
    position: absolute;
    z-index: -1;
    top: calc(100% - 11rem);
    right: -0.5625rem;
    width: max(40.625rem, 100svh - 12.5rem);
    aspect-ratio: 1;
    background: var(--day) center top / cover no-repeat;
    pointer-events: none;
  }

  :global(:root[data-theme="dark"]) .mountains {
    background-image: var(--night);
  }

  @media (prefers-color-scheme: dark) {
    :global(:root[data-theme="system"]) .mountains {
      background-image: var(--night);
    }
  }

  @media (min-width: 40rem) {
    .page {
      --day: image-set(
        url("../lib/components/welcome/mountains/wide-light.webp") 1x,
        url("../lib/components/welcome/mountains/wide-2x-light.webp") 2x
      );
      --night: image-set(
        url("../lib/components/welcome/mountains/wide-dark.webp") 1x,
        url("../lib/components/welcome/mountains/wide-2x-dark.webp") 2x
      );
      padding: 2.5rem var(--space-12) 1.25rem;
    }

    main {
      margin: 5.5rem calc(var(--space-12) * -1) auto;
      padding-inline: var(--space-12);
    }

    h1 {
      font-size: 4rem;
      line-height: 1.125;
    }

    .mountains {
      top: calc(100% - 26.5rem);
      right: 0;
      width: 100%;
      height: max(60rem, 100svh);
      aspect-ratio: auto;
    }
  }

  /* Past the small file's own width its dots would blur. */
  @media (min-width: 90.0625rem) {
    .page {
      --day: url("../lib/components/welcome/mountains/wide-2x-light.webp");
      --night: url("../lib/components/welcome/mountains/wide-2x-dark.webp");
    }
  }
</style>
