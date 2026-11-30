// The decision logic for the router: Jev answers each yes/no in `questions/atomic.ts`, and this file turns those
// answers into specialists, a difficulty and the two flags. The numbers here are the tunable part.
import { FEATURES } from "../questions/atomic.ts";
import type { Reading } from "./score.ts";

/** A `question` answer at or above this means the task needs no specialist. */
const QUESTION_GATE = 0.7;

/** Weights for the difficulty score, 0 (lookup) to 4 (new capability), starting from an ordinary change at 2. */
const DIFFICULTY = { base: 2, multiArea: 1, newCapability: 1.2, trivial: -1.5, question: -1.5 } as const;

/** The truth table: answers to the yes/no questions in, a router reading out. */
export function readingFromFeatures(features: Readonly<Record<string, number>>): Reading {
  const p = (id: string) => features[id] ?? 0;
  const asked = p("question") >= QUESTION_GATE ? 0 : 1;
  const specialist: Record<string, number> = {};
  for (const feature of FEATURES) {
    for (const role of feature.roles) specialist[role] = Math.max(specialist[role] ?? 0, p(feature.id) * asked);
  }
  const difficulty =
    DIFFICULTY.base +
    DIFFICULTY.multiArea * p("multi_area") +
    DIFFICULTY.newCapability * p("new_capability") +
    DIFFICULTY.trivial * p("trivial") +
    DIFFICULTY.question * p("question");
  return {
    specialist,
    difficulty: Math.min(4, Math.max(0, difficulty)),
    sensitive: p("sensitive"),
    review: p("review"),
  };
}
