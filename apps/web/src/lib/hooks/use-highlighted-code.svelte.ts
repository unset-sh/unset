// Brand's gallery code block highlighter (packages/brand/site/gallery/src/lib/registry/hooks/use-highlighted-code.svelte.ts),
// adapted for web: Biome's formatting, the #lib import, no undefined last line, and no streaming cache. A profile's
// markdown renders static (MarkdownDocument), so the whole block is tokenized at once instead of line by line.
import { usePageWork } from "#lib/components/markdown-body/page-work.js";
import { type HighlightedLine, type Highlighter, loadHighlighter } from "#lib/highlight/highlighter.js";

/**
 * Highlights `code` in `language`, within the time the page has left for it (page-work.ts); lines past that stay plain.
 * `current` holds one entry per line: a plain string until the highlighter loads, then its tokens, for a `CodeBlock.Line`.
 */
export function useHighlightedCode(value: () => string, language: () => string) {
  const colouring = usePageWork().colouring<ReturnType<Highlighter["highlight"]>>();
  $effect(() => colouring.free);
  let loaded = $state.raw<{ language: string; highlighter: Highlighter | null } | null>(null);

  $effect(() => {
    const lang = language();
    let cancelled = false;

    loadHighlighter(lang)
      .then((next) => {
        if (!cancelled) loaded = { language: lang, highlighter: next };
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  });

  const lines = $derived.by((): HighlightedLine[] => {
    const raw = value();
    // A trailing newline would render as an extra empty line.
    const code = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    const highlighter = loaded?.language === language() ? loaded.highlighter : null;
    return highlighter === null
      ? code.split("\n")
      : colouring.run((within) => highlighter.highlight(code, within)).lines;
  });

  return {
    get current() {
      return lines;
    },
  };
}
