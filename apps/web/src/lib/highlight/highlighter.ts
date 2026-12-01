// Brand's gallery code block highlighter (packages/brand/site/gallery/src/lib/registry/lib/highlighter.ts), adapted for
// web: Biome's formatting, exactOptionalPropertyTypes for grammarState, the GrammarState re-export so only this folder
// imports shiki, and brand's own Moss & clay themes (@unset-sh/brand/syntax/, packages/brand/README.md) in place of
// the gallery's github-light and github-dark. Web adds LANGUAGES and languageOfFile, for a code card's language.
import {
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
  type ThemedToken,
  type ThemeRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

// Add the languages you need. Each one loads the first time it is used.
const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

const aliases: Record<string, keyof typeof languages> = {
  js: "javascript",
  md: "markdown",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  yml: "yaml",
  zsh: "bash",
};

/** A language this highlighter knows, by the lowercase name a code card stores (code.json `language`). */
export type Language = keyof typeof languages;

/** The languages this highlighter knows. */
export const LANGUAGES = Object.keys(languages) as Language[];

/**
 * The language a file's name says by its extension ("headline.css" is css, "app.ts" typescript), or null when it says
 * none this highlighter knows: what a code card with no language is highlighted as (code.json `language`: absent
 * means readers guess from the file name).
 */
export function languageOfFile(fileName: string | undefined): Language | null {
  const dot = fileName?.lastIndexOf(".") ?? -1;
  if (fileName === undefined || dot <= 0) return null;
  const language = getLanguage(fileName.slice(dot + 1));
  return language === "ansi" ? null : language;
}

// The `name` in each brand theme file.
const LIGHT = "unset-moss-clay-light";
const DARK = "unset-moss-clay-dark";

// A JSON import types `type` as any string; Shiki wants "light" or "dark", which the file's own field says.
function brandTheme(theme: Omit<ThemeRegistration, "type">, type: "light" | "dark"): ThemeRegistration {
  return { ...theme, type };
}

let highlighter: Promise<HighlighterCore> | undefined;

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [
      import("@unset-sh/brand/syntax/moss-clay-light.json", { with: { type: "json" } }).then((theme) =>
        brandTheme(theme.default, "light"),
      ),
      import("@unset-sh/brand/syntax/moss-clay-dark.json", { with: { type: "json" } }).then((theme) =>
        brandTheme(theme.default, "dark"),
      ),
    ],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });

  return highlighter;
}

function getLanguage(language: string) {
  const name = language.toLowerCase();

  if (name === "ansi") {
    return name;
  }

  if (name in languages) {
    return name as keyof typeof languages;
  }

  return aliases[name] ?? null;
}

// One highlighted token. Render it as a `<span>` with this style and class.
export type HighlightedToken = {
  content: string;
  style?: string;
  class?: string;
};

// A line of plain text, or the highlighted tokens of a line.
export type { GrammarState };

export type HighlightedLine = string | HighlightedToken[];

function toHighlightedLine(tokens: ThemedToken[]): HighlightedToken[] {
  return tokens.map((token) => ({
    content: token.content,
    style: Object.entries(token.htmlStyle ?? {})
      .map(([property, value]) => `${property}:${value}`)
      .join(";"),
    class: "text-(--shiki-light) dark:text-(--shiki-dark)",
  }));
}

export type Highlighter = NonNullable<Awaited<ReturnType<typeof loadHighlighter>>>;

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language);

  if (!lang) {
    return null;
  }

  const shiki = await getHighlighter();

  if (lang !== "ansi" && !shiki.getLoadedLanguages().includes(lang)) {
    await shiki.loadLanguage(languages[lang]);
  }

  return {
    // Returns the tokens of each line, and the grammar state after the last
    // line. Pass that state back to continue where the code left off.
    highlight(code: string, state?: GrammarState) {
      const tokenize = (text: string) =>
        shiki.codeToTokens(text, {
          lang,
          themes: { light: LIGHT, dark: DARK },
          defaultColor: false,
          ...(state === undefined ? {} : { grammarState: state }),
        }).tokens;

      // ANSI has no grammar state, so each line is tokenized on its own and
      // gets the same colors whether it arrives in one piece or streams.
      const tokens = lang === "ansi" ? code.split("\n").flatMap((line) => tokenize(line)) : tokenize(code);

      return {
        lines: tokens.map((line) => toHighlightedLine(line)),
        state: shiki.getLastGrammarState(tokens),
      };
    },
  };
}

// Returns the tokens of each line, or null for a language that is not listed.
export async function highlightCode(code: string, language: string) {
  const highlighter = await loadHighlighter(language);

  return highlighter ? highlighter.highlight(code).lines : null;
}
