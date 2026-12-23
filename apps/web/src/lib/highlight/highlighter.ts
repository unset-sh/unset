// Brand's gallery code block highlighter (packages/brand/site/gallery/src/lib/registry/lib/highlighter.ts), adapted for
// web: brand's Moss & clay themes, a limit on the time colouring takes, and LANGUAGES and languageOfFile for a code card's
// language.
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

/** The language a file's name says by its extension ("app.ts" is typescript), or null when none is known; what a code card with no language is highlighted as. */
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

/** Characters. The time a line takes can grow with the cube of its length. */
const LONGEST_LINE = 300;
/** Milliseconds for one line in one theme; the rest of the line keeps the colour it had reached. */
const LINE_MS = 50;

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
    // Returns the tokens of each line, and how long that took. Colouring runs on the page's own thread and some
    // grammars take far longer than others over the same length, so it goes line by line and stops after `within`
    // milliseconds; the lines after that are plain, as is one longer than LONGEST_LINE.
    highlight(code: string, within: number, now: () => number = () => performance.now()) {
      const began = now();
      let state: GrammarState | undefined;
      const lines = code.split(/\r?\n/).map((line): HighlightedLine => {
        if (line.length > LONGEST_LINE || now() - began >= within) return line;
        const { tokens } = shiki.codeToTokens(line, {
          lang,
          themes: { light: LIGHT, dark: DARK },
          defaultColor: false,
          tokenizeTimeLimit: LINE_MS,
          ...(state === undefined ? {} : { grammarState: state }),
        });
        // ANSI has no grammar state.
        state = lang === "ansi" ? undefined : shiki.getLastGrammarState(tokens);
        return toHighlightedLine(tokens[0] ?? []);
      });

      return { lines, ms: now() - began };
    },
  };
}
