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

/** The tokens a token holds (inline tokens, list items, table cells), in document order. A picture's are its alt. */
function childrenOf(token: Token): Token[] {
  if (token.type === "image") return [];
  const out: Token[] = [];
  const take = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) take(item);
    else if (typeof value === "object" && value !== null && "type" in value) out.push(value);
  };
  for (const value of Object.values(token)) if (Array.isArray(value)) take(value);
  return out;
}

/** A picture's description as the words a reader sees: a picture inside it is its own description, a link its label. */
function wordsOf(token: Token): string {
  const inner = "tokens" in token && Array.isArray(token.tokens) ? (token.tokens as Token[]) : [];
  if (inner.length > 0) return inner.map(wordsOf).join("");
  return typeof token.text === "string" ? token.text : "";
}

/** Those words as plain text: every character markdown could read as syntax is escaped. */
const plain = (token: Token): string => wordsOf(token).replaceAll(/[\\`*_[\]!~<>#|$&]/g, "\\$&");

/**
 * A picture is its description. Streamdown 5.1.1 shows a picture it refuses as "[Image blocked: …]" with the
 * address in a title, and it refuses every at://did:… address, since the URL parser does (dist/Elements/Image.svelte,
 * dist/utils/url.js), so no picture may reach it.
 *
 * Pictures are found with Streamdown's own lexer, so code spans, indented and fenced code and an escaped `\![` are
 * left alone. Each token is found in the text in document order from where the last one ended. A picture whose text
 * cannot be placed that way (a blockquote or a list strips its prefixes from what it holds) has every copy of its
 * source replaced instead, and should one still be read, every `![` is escaped, so a picture is never left in.
 */
export function hidePictureAddresses(markdown: string): string {
  const once = withoutPictures(markdown);
  // Should the lexer still read a picture in what is left, every `![` is escaped: plain text, never a picture.
  return hasPicture(lex(once)) ? once.replaceAll("![", "\\![") : once;
}

function hasPicture(tokens: readonly Token[]): boolean {
  return tokens.some((token) => token.type === "image" || hasPicture(childrenOf(token)));
}

function withoutPictures(markdown: string): string {
  let cursor = 0;
  const cuts: { at: number; end: number; text: string }[] = [];
  const lost: Token[] = [];
  const visit = (token: Token): void => {
    const children = childrenOf(token);
    const raw = typeof token.raw === "string" ? token.raw : "";
    if (children.length > 0 || raw === "") {
      for (const child of children) visit(child);
      return;
    }
    const at = markdown.indexOf(raw, cursor);
    if (token.type === "image") {
      const text = plain(token);
      if (at < 0) lost.push(token);
      else cuts.push({ at, end: at + raw.length, text });
    }
    if (at >= 0) cursor = at + raw.length;
  };
  for (const token of lex(markdown)) visit(token);
  let out = "";
  let from = 0;
  for (const cut of cuts) {
    out += markdown.slice(from, cut.at) + cut.text;
    from = cut.end;
  }
  out += markdown.slice(from);
  for (const token of lost) {
    if (typeof token.raw === "string") out = out.replaceAll(token.raw, plain(token));
  }
  return out;
}
