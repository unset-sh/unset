// The self-hosted text classifier: a sequence-classification model served by Hugging Face Text Embeddings Inference
// inside the stack (POST /predict). Words never leave unset. A model reads a few hundred tokens at a time, so the
// words are split into pieces, sent in batches, and each label keeps its highest score across the pieces.
import type { Fetch } from "../egress/index.ts";
import type { Score, TextClassifier } from "../../domains/text-safety/screen.ts";

/** Short enough to stay under a 512-token model in any script, CJK included. */
const CHUNK_CHARS = 400;
/** Text Embeddings Inference's default --max-client-batch-size. */
const BATCH = 32;

/** `words` in pieces of at most `size` characters, cut at white space where a piece allows. */
export function chunksOf(words: readonly string[], size: number): string[] {
  const pieces: string[] = [];
  for (const text of words) {
    let rest = text.trim();
    while (rest.length > size) {
      const space = rest.lastIndexOf(" ", size);
      const cut = space > 0 ? space : size;
      pieces.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest !== "") pieces.push(rest);
  }
  return pieces;
}

function scoresOf(body: unknown, count: number): Score[][] | undefined {
  if (!Array.isArray(body) || body.length !== count) return undefined;
  const all: Score[][] = [];
  for (const piece of body) {
    if (!Array.isArray(piece)) return undefined;
    const scores: Score[] = [];
    for (const entry of piece) {
      const { label, score } = (entry ?? {}) as { label?: unknown; score?: unknown };
      if (typeof label !== "string" || typeof score !== "number" || !Number.isFinite(score)) return undefined;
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
}): TextClassifier {
  const size = options.chunkChars ?? CHUNK_CHARS;
  const batch = options.batch ?? BATCH;
  const url = new URL("/predict", options.origin).href;
  return async (words) => {
    const pieces = chunksOf(words, size);
    const best = new Map<string, number>();
    for (let at = 0; at < pieces.length; at += batch) {
      const inputs = pieces.slice(at, at + batch);
      try {
        const response = await options.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inputs: inputs.map((piece) => [piece]) }),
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
