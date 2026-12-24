// Streamdown's lexer (svelte-streamdown 5.1.1 on marked 18.0.12) within a limit of work. Its time grows much faster than
// some texts do: nested quotes and lists, open emphasis, brackets, wide tables. Nothing can stop it once it runs, so its
// steps are counted as they happen, in nanoseconds as measured on Bun 1.4.5, and a text that uses up its allowance is not
// read as Markdown. Steps are counted, not time, so the server and the browser decide the same.
import { lex } from "svelte-streamdown";

/** A token as svelte-streamdown's `lex` returns it, as far as this reads. */
export type Token = { readonly type?: unknown; readonly raw?: unknown; readonly text?: unknown };

type Method = (this: Marked, source: string, ...rest: unknown[]) => unknown;

/** The parts of marked's Lexer and Tokenizer that do the work. */
type Marked = Record<string, Method> & {
  readonly options: { readonly extensions?: unknown; readonly tokenizer: Marked };
  readonly tokens: { links: Record<string, unknown> };
  readonly inlineQueue: unknown[];
};

/** The work the running `withinWork` call may still do. Outside one, reading has no limit. */
let left = Number.POSITIVE_INFINITY;

/** Counts work done; past the allowance it throws, which `lex` answers with plain text and `withinWork` with nothing. */
export function countWork(work: number): void {
  left -= work;
  if (left < 0) throw new RangeError("This text takes too much work to read as Markdown");
}

/** What any block costs, however short. */
const BLOCK = 1000;

/** How far a block that starts here can reach: to the first blank line. */
function paragraphLength(source: string): number {
  const end = source.search(/\n[ \t]*\n/);
  return end < 0 ? source.length : end;
}

/** A table fills each row up to its widest one, and its rule reads a line once more for each bar in it. */
function tableWork(source: string): number {
  if (!source.includes("|")) return 0;
  let rows = 0;
  let widest = 0;
  let rereads = 0;
  for (const line of source.split("\n")) {
    const cells = line.split("|").length;
    if (cells > 1) rows += 1;
    widest = Math.max(widest, cells);
    rereads += (cells - 1) * line.length;
  }
  return rows * widest * 2000 + rereads / 4;
}

/** Each `[` is followed to its own `]`, or to the end of the text. */
function bracketWork(source: string): number {
  if (!source.includes("[")) return 0;
  const open: number[] = [];
  let read = 0;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (char === "\\" && source[at + 1] !== "[") at += 1;
    else if (char === "[") open.push(at);
    else if (char === "]") read += at - (open.pop() ?? at);
  }
  for (const at of open) read += source.length - at;
  return read * 20;
}

/** Each `$` is followed to the next one that is not escaped, or to the end of its line. */
function mathWork(source: string): number {
  if (!source.includes("$")) return 0;
  let read = 0;
  let open = 0;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    read += open;
    if (char === "\n") open = 0;
    else if (char === "$") open = source[at - 1] === "\\" ? open + 1 : 1;
  }
  return read * 10;
}

function countBefore(owner: Marked, name: string, work: (source: string) => number): void {
  const method = owner[name] as Method;
  owner[name] = function (source, ...rest) {
    countWork(work(source));
    return method.call(this, source, ...rest);
  };
}

/** Emphasis that closes reads its own length; emphasis that does not reads the rest of the text. */
function countEmphasis(owner: Marked, name: string): void {
  const method = owner[name] as Method;
  owner[name] = function (source, ...rest) {
    const token = method.call(this, source, ...rest) as { readonly raw: string } | undefined;
    if (token !== undefined || /^[*_~]/.test(source)) countWork((token?.raw ?? source).length * 25);
    return token;
  };
}

/**
 * Streamdown reads every quote with one marked lexer it never empties, so each quote ever shown stays in memory, and a
 * link definition in a quote works only the first time. That lexer is the one without extensions; what it queues is
 * never used, and marked looks back at no more than two entries.
 */
function emptyQuoteLexer(lexing: Marked): void {
  const blockTokens = lexing.blockTokens as Method;
  let depth = 0;
  lexing.blockTokens = function (source, ...rest) {
    if (this.options.extensions !== undefined) return blockTokens.call(this, source, ...rest);
    if (depth === 0) this.tokens.links = Object.create(null) as Record<string, unknown>;
    if (this.inlineQueue.length > 2) this.inlineQueue.splice(0, this.inlineQueue.length - 2);
    depth += 1;
    try {
      return blockTokens.call(this, source, ...rest);
    } finally {
      depth -= 1;
    }
  };
}

/** Counts marked's own steps. Streamdown does not export marked's classes, but hands the lexer to an extension. */
function countSteps(lexer: Marked): void {
  const lexing = Object.getPrototypeOf(lexer) as Marked;
  const rules = Object.getPrototypeOf(Object.getPrototypeOf(lexer.options.tokenizer)) as Marked;
  emptyQuoteLexer(lexing);
  // Every quote, list item and other container is read again by this method, so nesting counts itself.
  countBefore(lexing, "blockTokens", (source) => BLOCK + source.length * 20 + tableWork(source));
  countBefore(lexing, "inlineTokens", (source) => source.length + bracketWork(source));
  countBefore(rules, "blockquote", (source) => (/^ {0,3}>/.test(source) ? paragraphLength(source) * 10 : 0));
  countBefore(rules, "lheading", (source) => paragraphLength(source) * 150);
  countBefore(rules, "table", (source) => (/^[^\n]*\n {0,3}[|:-]/.test(source) ? paragraphLength(source) * 200 : 0));
  countEmphasis(rules, "emStrong");
  countEmphasis(rules, "del");
}

lex("a", [
  {
    name: "find-lexer",
    level: "block",
    tokenizer() {
      countSteps(this.lexer as unknown as Marked);
      return undefined;
    },
  },
]);

/** Runs at every place where Streamdown's own rules matched nothing; each of those rules may have read the rest. */
const COUNT_PLACES: NonNullable<Parameters<typeof lex>[1]> = [
  {
    name: "count-blocks",
    level: "block",
    tokenizer(source) {
      countWork(BLOCK + source.length / 4);
      return undefined;
    },
  },
  {
    name: "count-inline",
    level: "inline",
    start(source) {
      countWork(source.length / 3 + mathWork(source));
      return undefined;
    },
    tokenizer(source) {
      countWork(source.length * (/^[[!\\]/.test(source) ? 2 : 1 / 3));
      return undefined;
    },
  },
];

/** What the running `withinWork` call read last: the passes over a text often leave it as it was. */
let last: { readonly markdown: string; readonly tokens: readonly Token[] } | undefined;

/** The tokens Streamdown shows for `markdown`: a bracket is no citation, as the pages name no sources. */
export function readMarkdown(markdown: string): readonly Token[] {
  if (last?.markdown === markdown) return last.tokens;
  const tokens = lex(markdown, COUNT_PLACES, undefined, false);
  // `lex` answers the error above with plain text, so ask again whether the allowance was used up.
  countWork(0);
  if (left < Number.POSITIVE_INFINITY) last = { markdown, tokens };
  return tokens;
}

/** What `task` gives, or undefined when it reads more than `allowance` allows, with the work it did. */
export function withinWork<T>(
  allowance: number,
  task: () => T,
): { readonly result: T | undefined; readonly work: number } {
  left = allowance;
  try {
    const result = task();
    return { result, work: allowance - left };
  } catch (error) {
    if (left >= 0) throw error;
    return { result: undefined, work: allowance };
  } finally {
    left = Number.POSITIVE_INFINITY;
    last = undefined;
  }
}
