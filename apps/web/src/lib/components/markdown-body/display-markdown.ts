import { linesWork, PageWork, TOKEN_WORK } from "./page-work.ts";
import { countWork, readMarkdown, type Token, withinWork } from "./read-markdown.ts";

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

/** One stretch of the source and what replaces it. */
type Cut = { at: number; end: number; text: string };

/** The tokens a token holds (inline tokens, list items, table cells, a footnote reference's footnote), in document order. A picture holds none. */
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

/** A footnote's body, read as the popover reads it: Streamdown keeps it as source lines with empty `tokens`. */
function footnoteBody(token: Token): Token[] {
  if (token.type !== "footnote" || !("lines" in token) || !Array.isArray(token.lines)) return [];
  return token.lines.flatMap((line: unknown) => (typeof line === "string" ? readMarkdown(line) : []));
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
    .replaceAll(/\s+/g, (space) => (space.includes("\n") ? " " : space));

const escapeRegExp = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a token's source sits in `markdown`, from `from` on. Blockquotes and lists strip line prefixes, so a multi-line token may have one before each line. */
function locate(markdown: string, raw: string, from: number): { at: number; end: number } | undefined {
  const at = markdown.indexOf(raw, from);
  if (at >= 0) return { at, end: at + raw.length };
  countWork(markdown.length - from);
  if (!raw.includes("\n")) return undefined;
  const lines = raw.split("\n");
  countWork(lines.length * (markdown.length - from));
  const pattern = new RegExp(lines.map(escapeRegExp).join("\\n[ \\t>]*"), "g");
  pattern.lastIndex = from;
  const match = pattern.exec(markdown);
  return match === null ? undefined : { at: match.index, end: match.index + match[0].length };
}

/** Every leaf token in document order, with where its source sits (undefined when it cannot be placed). A footnote reference is a leaf. */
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
  for (const token of readMarkdown(markdown)) visit(token);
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

/** A footnote definition at the start of a line, as Streamdown reads one. */
const footnoteStart = /^\[(?=\^[\w:-]{1,200}\]:)/gm;

/** Footnotes as plain text (`[^1]` and `[^1]: …` where written), since Streamdown shows them only in a script-opened popover and the public page runs no script. Code is left alone. */
export function plainFootnotes(markdown: string): string {
  if (!markdown.includes("[^")) return markdown;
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
  const blocks = readMarkdown(markdown);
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

/** What one text may cost to read, in the units of read-markdown.ts: about four times the costliest of 2,000 README files and change logs. */
const WORK = { least: 5_000_000, perCharacter: 2500, countedCharacters: 20_000 };

/** What drawing the tokens costs: each is an element or more, and a code block draws each line. */
function drawingWork(tokens: readonly Token[]): number {
  let work = 0;
  for (const token of tokens) {
    work += token.type === "code" ? linesWork(String(token.text)) : TOKEN_WORK;
    work += drawingWork(childrenOf(token));
  }
  return work;
}

/**
 * Stored page text as Streamdown is to show it: kept empty lines, footnotes as plain text, then every picture as its
 * description. Undefined when that takes too much work for one text, or more than `page` has left: the text is then
 * shown as it was written.
 */
export function displayMarkdown(markdown: string, page = new PageWork()): string | undefined {
  const own = WORK.least + WORK.perCharacter * Math.min(markdown.length, WORK.countedCharacters);
  const { result, work } = withinWork(Math.min(own, page.left), () => {
    const shown = hidePictureAddresses(plainFootnotes(emptyLines(markdown)));
    // Streamdown reads the text once more itself, so what it is given must be within the allowance too.
    return { shown, drawing: drawingWork(readMarkdown(shown)) };
  });
  page.take(work);
  return result !== undefined && page.take(result.drawing) ? result.shown : undefined;
}

/** What the editor writes for an empty line it keeps (Milkdown's `EMPTY_LINE_PLACEHOLDER`). */
const EMPTY_LINE = "<br />";

/** A line of nothing but spaces, written as character references (`&#x20;` from the editor, `&nbsp;` in older text). */
const BLANK_REFERENCES = /^(?:&nbsp;|&#x0*(?:20|a0);|&#0*(?:32|160);)+$/i;

/** The editor keeps an empty line as an HTML `<br />` block; the display shows raw HTML as text, so each becomes a non-breaking space and the line reads as empty. Code is left alone. */
export function emptyLines(markdown: string): string {
  if (!markdown.includes(EMPTY_LINE) && !markdown.includes("&")) return markdown;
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

/** A picture is its description: Streamdown refuses at://did:… addresses, so none may reach it. Found with its own lexer, so code and an escaped `\![` are left alone. */
export function hidePictureAddresses(markdown: string): string {
  if (!markdown.includes("![")) return markdown;
  const cuts: Cut[] = [];
  eachLeaf(markdown, (token, place) => {
    if (token.type === "image" && place !== undefined) cuts.push({ ...place, text: plain(token) });
  });
  const once = applyCuts(markdown, cuts);
  return hasPicture(readMarkdown(once)) ? escapePictures(once) : once;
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
  const blocks = readMarkdown(markdown);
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
