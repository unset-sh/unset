import { lex } from "svelte-streamdown";

/** An absolute http(s) URL. Anything else is not a link. */
export function httpHref(href: string): string | undefined {
  if (href.trim() !== href) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** A token as svelte-streamdown 5.1.1's `lex` (marked 18.0.12 and its extensions) returns it, as far as this reads. */
type Token = { readonly type?: unknown; readonly raw?: unknown; readonly text?: unknown };

/** One stretch of the source and what replaces it. */
type Cut = { at: number; end: number; text: string };

/**
 * The tokens a token holds (inline tokens, list items, table cells, a footnote reference's footnote), in document
 * order. Arrays and objects are both followed: a footnote reference holds its footnote in `content`. A picture's
 * tokens are its alt, so it holds none.
 */
function childrenOf(token: Token): Token[] {
  if (token.type === "image") return [];
  const out: Token[] = [];
  const take = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) take(item);
    else if (typeof value === "object" && value !== null && "type" in value) out.push(value);
  };
  for (const value of Object.values(token)) take(value);
  return out;
}

/**
 * A footnote's body, read as the popover reads it. Streamdown 5.1.1 keeps it as source lines (`lines`, with `tokens`
 * empty) and renders each line as its own block (dist/marked/marked-footnotes.js, dist/Elements/FootnoteRef.svelte).
 */
function footnoteBody(token: Token): Token[] {
  if (token.type !== "footnote" || !("lines" in token) || !Array.isArray(token.lines)) return [];
  return token.lines.flatMap((line: unknown) => (typeof line === "string" ? lex(line) : []));
}

/** A picture's description as the words a reader sees: a picture inside it is its own description, a link its label. */
function wordsOf(token: Token): string {
  const inner = "tokens" in token && Array.isArray(token.tokens) ? (token.tokens as Token[]) : [];
  if (inner.length > 0) return inner.map(wordsOf).join("");
  return typeof token.text === "string" ? token.text : "";
}

/** Those words as plain text on one line: every character markdown could read as syntax is escaped. */
const plain = (token: Token): string =>
  wordsOf(token)
    .replaceAll(/[\\`*_[\]!~<>#|$&]/g, "\\$&")
    .replaceAll(/\s*\n\s*/g, " ");

const escapeRegExp = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where a token's source sits in `markdown`, from `from` on. A blockquote or a list strips its line prefixes (`>`,
 * the indent) from what it holds, so a token over several lines may have one before each of its lines.
 */
function locate(markdown: string, raw: string, from: number): { at: number; end: number } | undefined {
  const at = markdown.indexOf(raw, from);
  if (at >= 0) return { at, end: at + raw.length };
  if (!raw.includes("\n")) return undefined;
  const pattern = new RegExp(raw.split("\n").map(escapeRegExp).join("\\n[ \\t>]*"), "g");
  pattern.lastIndex = from;
  const match = pattern.exec(markdown);
  return match === null ? undefined : { at: match.index, end: match.index + match[0].length };
}

/**
 * Every leaf token in document order, with where its source sits (or undefined when it cannot be placed). Each is
 * looked for from where the last one placed ended. A footnote reference is a leaf: its footnote sits elsewhere.
 */
function eachLeaf(markdown: string, take: (token: Token, place: { at: number; end: number } | undefined) => void) {
  let cursor = 0;
  const visit = (token: Token): void => {
    const children = token.type === "footnoteRef" ? [] : childrenOf(token);
    const raw = typeof token.raw === "string" ? token.raw : "";
    if (children.length > 0 || raw === "") {
      for (const child of children) visit(child);
      return;
    }
    const place = locate(markdown, raw, cursor);
    take(token, place);
    if (place !== undefined) cursor = place.end;
  };
  for (const token of lex(markdown)) visit(token);
}

function applyCuts(markdown: string, cuts: readonly Cut[]): string {
  let out = "";
  let from = 0;
  for (const cut of cuts) {
    out += markdown.slice(from, cut.at) + cut.text;
    from = cut.end;
  }
  return out + markdown.slice(from);
}

/** A footnote definition at the start of a line, as Streamdown 5.1.1 reads one (dist/marked/marked-footnotes.js). */
const footnoteStart = /^\[(?=\^[\w:-]{1,200}\]:)/gm;

/**
 * Footnotes as plain text: a reference reads `[^1]` where it stands and its footnote reads `[^1]: …` where it was
 * written. Streamdown shows a footnote only in a popover that a script opens, and the public page has none
 * (`csr = false`). Each is escaped where the lexer found it, so code is left alone. Streamdown's `lex` drops a
 * top-level footnote, so those are found in the source between the blocks it returns, which is never code.
 */
export function plainFootnotes(markdown: string): string {
  const cuts: Cut[] = [];
  eachLeaf(markdown, (token, place) => {
    if (place !== undefined && (token.type === "footnoteRef" || token.type === "footnote")) {
      cuts.push({ at: place.at, end: place.at + 1, text: "\\[" });
    }
  });
  let cursor = 0;
  const gap = (end: number): void => {
    for (const match of markdown.slice(cursor, end).matchAll(footnoteStart)) {
      const at = cursor + match.index;
      cuts.push({ at, end: at + 1, text: "\\[" });
    }
  };
  const blocks: readonly Token[] = lex(markdown);
  for (const token of blocks) {
    const place = typeof token.raw === "string" ? locate(markdown, token.raw, cursor) : undefined;
    if (place === undefined) continue;
    gap(place.at);
    cursor = place.end;
  }
  gap(markdown.length);
  return applyCuts(
    markdown,
    [...cuts].sort((a, b) => a.at - b.at),
  );
}

/**
 * Stored page text as the display shows it: kept empty lines, footnotes as plain text, then every picture as its
 * description.
 */
export function displayMarkdown(markdown: string): string {
  return hidePictureAddresses(plainFootnotes(emptyLines(markdown)));
}

/** What the editor writes for an empty line it keeps (@milkdown/preset-commonmark 7.23.0 `EMPTY_LINE_PLACEHOLDER`). */
const EMPTY_LINE = "<br />";

/**
 * A line of nothing but spaces, written as character references: the editor writes `&#x20;` for a line it holds only
 * a space on (mdast-util-to-markdown 2.2.4 encodes a leading space), and older text holds `&nbsp;`.
 */
const BLANK_REFERENCES = /^(?:&nbsp;|&#x0*(?:20|a0);|&#0*(?:32|160);)+$/i;

/**
 * The editor keeps an empty line as an HTML `<br />` block, and the display shows raw HTML and character references
 * as text, so each such block, and each line of nothing but space references, is a non-breaking space character
 * instead: the line stays and reads as empty. Found with the lexer, so code is left alone.
 */
export function emptyLines(markdown: string): string {
  const cuts: Cut[] = [];
  eachLeaf(markdown, (token, place) => {
    if (place === undefined) return;
    const raw = String(token.raw).trim();
    if (token.type === "html" && raw === EMPTY_LINE) {
      const at = markdown.indexOf(EMPTY_LINE, place.at);
      cuts.push({ at, end: at + EMPTY_LINE.length, text: "\u00a0" });
    } else if (token.type === "text" && BLANK_REFERENCES.test(raw)) {
      const at = markdown.indexOf(raw, place.at);
      cuts.push({ at, end: at + raw.length, text: "\u00a0" });
    }
  });
  return applyCuts(markdown, cuts);
}

/**
 * A picture is its description. Streamdown 5.1.1 shows a picture it refuses as "[Image blocked: …]" with the
 * address in a title, and it refuses every at://did:… address, since the URL parser does (dist/Elements/Image.svelte,
 * dist/utils/url.js), so no picture may reach it.
 *
 * Pictures are found with Streamdown's own lexer, so code spans, indented and fenced code and an escaped `\![` are
 * left alone. Each token is found in the text in document order from where the last one ended, past the prefixes a
 * blockquote or a list strips. Should a picture still be read in what is left, every `![` is escaped in the
 * top-level blocks that read one (never a code block) and in the footnotes between them, so a picture is never left
 * in.
 */
export function hidePictureAddresses(markdown: string): string {
  const cuts: Cut[] = [];
  eachLeaf(markdown, (token, place) => {
    if (token.type === "image" && place !== undefined) cuts.push({ ...place, text: plain(token) });
  });
  const once = applyCuts(markdown, cuts);
  return hasPicture(lex(once)) ? escapePictures(once) : once;
}

function hasPicture(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) => token.type === "image" || hasPicture(childrenOf(token)) || hasPicture(footnoteBody(token)),
  );
}

/** Every `![` as plain text, outside code blocks: in each top-level block that reads a picture, and between blocks. */
function escapePictures(markdown: string): string {
  const escape = (text: string): string => text.replaceAll("![", "\\![");
  let out = "";
  let cursor = 0;
  const blocks: readonly Token[] = lex(markdown);
  for (const token of blocks) {
    const place = typeof token.raw === "string" ? locate(markdown, token.raw, cursor) : undefined;
    if (place === undefined) continue;
    const block = markdown.slice(place.at, place.end);
    out += escape(markdown.slice(cursor, place.at));
    out += token.type !== "code" && hasPicture([token]) ? escape(block) : block;
    cursor = place.end;
  }
  return out + escape(markdown.slice(cursor));
}
