// The one question set the evaluation (`eval/run-full.ts`) and the prompt router (`router/route.ts`) both ask, so the
// head is always fitted on exactly what the router sends. Written to TypeSafe's skill: one concrete judgment per
// question, a yes/no per role instead of a count, escape answers, and every decision made in code.
import { choice, noul, score } from "@typesafe-ai/sdk";
import roleText from "./roles.json" with { type: "json" };
import router from "./router.json" with { type: "json" };
import { FEATURES } from "./atomic.ts";

/** The first-party and upstream roles with their routing description. */
export const ROLES = Object.entries(roleText as Record<string, string>).filter(([name]) => name !== "note");

// Each question gets only what it needs: the task text. Nothing else about the repository or the labels is sent.
export const QUESTIONS = {
  // A yes/no per role. Counting roles happens in the head, not in Jev.
  ...Object.fromEntries(
    ROLES.map(([name, text]) => [
      `role_${name}`,
      noul(`Would the ${name} role be needed for part of this task, as the lead or as a helper? That role: ${text}`),
    ]),
  ),
  // Escape answers, so a task Jev cannot place has somewhere to go.
  none: noul("Is this task one that no specialist role is needed for, such as a question, a note or a one-line edit?"),
  insufficient: noul(
    "Is the task text too short or vague to tell which part of the product it changes? Answer yes when a person would have to ask what is meant.",
  ),
  // One choice among the roles, with the two escape options.
  lead: choice(router.specialist.instructions, {
    ...Object.fromEntries(ROLES),
    none: router.specialist.none,
    insufficient_evidence: "The task text is too vague to tell which role owns it.",
  }),
  // The router's judgments, one concrete question each.
  ...Object.fromEntries(FEATURES.map((f) => [`f_${f.id}`, noul(f.yes, { false: f.no })])),
  difficulty: score(router.difficulty.instructions, router.difficulty.levels),
  sensitive: noul(router.sensitive.instructions),
  review: noul(router.review.instructions),
};
