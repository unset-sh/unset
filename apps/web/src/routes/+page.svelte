<script lang="ts">
  import markLight from "@unset-sh/brand/logo/unset-mark-onyx.svg";
  import markDark from "@unset-sh/brand/logo/unset-mark-platinum.svg";
  import { onMount } from "svelte";
  import { resolve } from "$app/paths";
  import { enhance, type SubmitFunction } from "$app/forms";
  import { isTheme, THEMES, type Theme } from "#lib/theme.ts";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import AsciiScene from "#lib/components/welcome/ascii-scene.svelte";
  import "./homepage.css";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const THEME_ICONS = { dark: "bulb-off", light: "bulb-on", system: "laptop" } as const;
  let savedChoice = $state<Theme>();
  const theme = $derived(savedChoice ?? form?.saved ?? data.theme);
  let savingTheme = $state(false);
  let themeFeedback = $state<string | null>(null);
  let announcement = $state("");
  const themeError = $derived(themeFeedback ?? form?.error ?? "");
  let interactive = $state(false);
  let paused = $state(false);

  const saveTheme: SubmitFunction<{ saved: Theme }, { error: string }> = ({ cancel }) => {
    if (savingTheme) {
      cancel();
      return;
    }
    savingTheme = true;
    themeFeedback = "";
    announcement = "Saving appearance…";
    return ({ result }) => {
      if (result.type === "success" && isTheme(result.data?.saved)) {
        const saved = result.data.saved;
        savedChoice = saved;
        document.documentElement.dataset.theme = saved;
        document
          .querySelector('meta[name="color-scheme"]')
          ?.setAttribute("content", saved === "system" ? "light dark" : saved);
        announcement = "Appearance saved.";
      } else {
        themeFeedback =
          result.type === "failure" && result.data?.error
            ? result.data.error
            : "We couldn’t save your appearance. Your previous choice is still active. Try again.";
        announcement = "";
      }
      savingTheme = false;
    };
  };

  onMount(() => {
    interactive = true;
  });
</script>

{#snippet mark()}
  <img class="mark-dark" src={markDark} width="828" height="220" alt="" />
  <img class="mark-light" src={markLight} width="828" height="220" alt="" />
{/snippet}

<a class="skip-link" href="#main">Skip to content</a>
<div class="homepage" id="top">
  <header class="site-header">
    <div class="header-inner wrap">
      <a class="brand" href="#top" aria-label="unset home">
        <span class="brand-mark">{@render mark()}</span>
        <span>unset<span class="brand-suffix">.sh</span></span>
      </a>
      <span class="header-note">A space to be yourself</span>
      <nav aria-label="Main navigation">
        <a class="about-link" href="#about">About unset</a>
        <form
          class="theme-controls bg-accent dark:bg-card"
          method="POST"
          action="?/theme"
          aria-label="Appearance"
          aria-busy={savingTheme}
          use:enhance={saveTheme}
        >
          <!-- Brand's segmented control (Tabs): the selection rises off the muted track; hover only lifts the label. -->
          {#each THEMES as option (option.value)}
            <IconButton
              icon={THEME_ICONS[option.value]}
              label={option.label}
              variant="ghost"
              class="text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm dark:aria-pressed:bg-muted"
              aria-pressed={theme === option.value}
              type="submit"
              name="theme"
              value={option.value}
              disabled={savingTheme}
            />
          {/each}
        </form>
      </nav>
    </div>
    {#if themeError}<p class="theme-error wrap" role="alert">{themeError}</p>{/if}
    <p class="sr-only" role="status">{announcement}</p>
  </header>

  <main id="main" tabindex="-1">
    <section class="hero" aria-labelledby="hero-title">
      <div class="hero-grid wrap">
        <div class="hero-art">
          <div class="art-scene" aria-hidden="true">
            <AsciiScene {paused} />
            <div class="art-caption"><span>Many pieces. One you.</span></div>
          </div>
          <Button
            class="motion-control"
            variant="ghost"
            size="sm"
            disabled={!interactive}
            aria-pressed={paused}
            onclick={() => (paused = !paused)}>{paused ? "Resume motion" : "Pause motion"}</Button
          >
        </div>

        <div class="hero-copy">
          <h1 id="hero-title"><span>Your corner</span><span>of the internet.</span></h1>
          <p class="hero-description">
            A place for what you make, what you care about, and where to find you. We’re building profiles that feel
            like you.
          </p>
          {#if data.signedIn}
            <div class="hero-actions">
              <Button href={resolve("/(app)/home")} data-sveltekit-reload size="lg">Go to your home</Button>
            </div>
          {:else}
            <p class="signin-guidance" id="signin-guidance">
              Sign in with the handle of an existing account, like <span class="handle-example">you.bsky.social</span>.
            </p>
            <div class="hero-actions">
              <Button
                class="signin-button"
                href={resolve("/login")}
                data-sveltekit-reload
                size="lg"
                disabled={savingTheme}
                aria-describedby="signin-guidance">Sign in to unset</Button
              >
              <Button
                class="visitor-button"
                variant="outline"
                size="lg"
                href={resolve("/(app)/home")}
                data-sveltekit-reload
                disabled={savingTheme}
                aria-describedby="visitor-note">Preview the early app</Button
              >
            </div>
            <p class="visitor-note" id="visitor-note">Explore people and public pages without an account.</p>
            <div class="identity-note">
              <p>Your account’s server handles your password.</p>
            </div>
          {/if}
        </div>
      </div>

      <div class="hero-status">
        <div class="status-inner wrap">
          <p>
            <span class="status-dot" aria-hidden="true"></span> In development
          </p>
          <div class="status-actions">
            <a href="#about">Meet unset <span aria-hidden="true">↓</span></a>
          </div>
        </div>
      </div>
    </section>

    <section class="about-section wrap" id="about" aria-labelledby="about-title">
      <div class="about-heading">
        <h2 id="about-title">A little more room<br />to be you.</h2>
        <p>
          Your introduction, projects and favourite links, brought together. We’re starting with your identity and
          building from there.
        </p>
      </div>
      <div class="principles">
        <article>
          <h3>Make it yours.</h3>
          <p>A space for your words, projects and collections. That’s the direction we’re building toward.</p>
        </article>
        <article>
          <h3>An identity you own.</h3>
          <p>Your public profile is kept in your own account, so you can take it with you.</p>
        </article>
        <article>
          <h3>Built on open foundations.</h3>
          <p>Sign in with an account you already have. Your identity starts with your account.</p>
        </article>
      </div>
    </section>
  </main>

  <footer class="site-footer wrap">
    <a class="footer-brand" href="#top">unset.sh</a>
    <p>Your corner of the internet.</p>
    <nav aria-label="More about unset">
      <a href="#about">About unset</a><a href={resolve("/legal/[document=legal]", { document: "terms" })}>Terms</a><a
        href={resolve("/legal/[document=legal]", { document: "privacy" })}>Privacy</a
      ><a href="https://github.com/unset-sh">GitHub</a>
    </nav>
  </footer>
</div>
