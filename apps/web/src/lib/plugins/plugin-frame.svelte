<script lang="ts">
  // One opening of a plugin's page: the frame, and the private channel it is given once. The frame is our wrapper page
  // (routes/(app)/plugins/[name]/wrapper), which shows the plugin's own page and lets it go nowhere else. `load` fires
  // here once both have loaded. A page that loads itself again gets no second channel. The page around this one makes a
  // new component for another plugin, package or place, so a channel never outlives the document it was opened for.
  import { onMount, untrack } from "svelte";
  import { on } from "svelte/events";
  import { openFrameChannel } from "./frame-channel.ts";

  let {
    title,
    src,
    opened,
    invoke,
  }: {
    title: string;
    src: string;
    /** What the page was opened with. */
    opened: string;
    invoke: (input: unknown, opened: string) => Promise<{ outcome: unknown } | undefined>;
  } = $props();

  // What this frame shows, whatever the page's data says later.
  const shown = untrack(() => opened);
  let listening = $state(false);
  let port: MessagePort | undefined;
  onMount(() => {
    listening = true;
    return () => port?.close();
  });

  /** Listens for `load` from here, as the server would write an `onload` into the page, which its policy refuses. */
  function connected(frame: HTMLIFrameElement) {
    return on(frame, "load", () => {
      if (port !== undefined || !frame.contentWindow) return;
      port = openFrameChannel(frame.contentWindow, (input) => invoke(input, shown));
    });
  }
</script>

<noscript><p class="m-0 text-sm text-muted-foreground">Plugins need JavaScript.</p></noscript>
<iframe {title} src={listening ? src : undefined} {@attach connected} class="h-96 w-full rounded-md border"></iframe>
