// The self-hosted text classifier: a sequence-classification model served by Hugging Face Text Embeddings Inference
// inside the stack (POST /predict). Words never leave unset. A model reads a few hundred tokens at a time, so the
// words are split into pieces, sent in batches, and each label keeps its highest score across the pieces.
import type { Fetch } from "../egress/index.ts";
import type { Score, TextClassifier } from "../../shared/text-safety/screen.ts";

/** Short enough to stay under a 512-token model in any script, CJK included. */
const CHUNK_CHARS = 400;
/** Text Embeddings Inference's default --max-client-batch-size. */
const BATCH = 32;
/** The time all batches of one text have together. */
const ANSWER_WITHIN_MS = 5_000;

/** Whether a cut at `at` parts the two halves of one character. */
const partsPair = (text: string, at: number) => (text.codePointAt(at - 1) ?? 0) > 0xffff;

/**
 * `words` in pieces of at most `size` characters, two or more, cut at white space where a piece allows and never between
 * the two halves of an emoji, which are no text on their own.
 */
export function chunksOf(words: readonly string[], size: number): string[] {
  const pieces: string[] = [];
  for (const text of words) {
    let rest = text.trim();
    while (rest.length > size) {
      const space = rest.lastIndexOf(" ", size);
      const cut = space > 0 ? space : partsPair(rest, size) ? size - 1 : size;
      pieces.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest !== "") pieces.push(rest);
  }
  return pieces;
}

/** One list of scores for each of `count` pieces, or undefined when any of it is missing or is no label and probability. */
function scoresOf(body: unknown, count: number): Score[][] | undefined {
  if (!Array.isArray(body) || body.length !== count) return undefined;
  const all: Score[][] = [];
  for (const piece of body) {
    if (!Array.isArray(piece) || piece.length === 0) return undefined;
    const scores: Score[] = [];
    for (const entry of piece) {
      const { label, score } = (entry ?? {}) as { label?: unknown; score?: unknown };
      if (typeof label !== "string" || label.trim() === "") return undefined;
      if (typeof score !== "number" || !(score >= 0 && score <= 1)) return undefined;
      scores.push({ label, score });
    }
    all.push(scores);
  }
  return all;
}

export function createTextClassifier(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly chunkChars?: number;
  readonly batch?: number;
  readonly withinMs?: number;
}): TextClassifier {
  const { chunkChars: size = CHUNK_CHARS, batch = BATCH, withinMs = ANSWER_WITHIN_MS } = options;
  if (!Number.isInteger(size) || size < 2) throw new RangeError("chunkChars must be an integer of at least 2");
  if (!Number.isInteger(batch) || batch < 1) throw new RangeError("batch must be a positive integer");
  const url = new URL("/predict", options.origin).href;
  return async (words) => {
    const pieces = chunksOf(words, size);
    const best = new Map<string, number>();
    // Not the time of the save it follows, which is over by then.
    const signal = AbortSignal.timeout(withinMs);
    for (let at = 0; at < pieces.length; at += batch) {
      const inputs = pieces.slice(at, at + batch);
      try {
        const response = await options.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inputs: inputs.map((piece) => [piece]) }),
          signal,
        });
        if (response.status !== 200) return "unavailable";
        const scores = scoresOf(await response.json(), inputs.length);
        if (scores === undefined) return "unavailable";
        for (const { label, score } of scores.flat()) best.set(label, Math.max(best.get(label) ?? 0, score));
      } catch {
        return "unavailable";
      }
    }
    return [...best].map(([label, score]) => ({ label, score }));
  };
}
