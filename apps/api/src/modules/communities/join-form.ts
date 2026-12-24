// What a community asks of people who want in, when it lets members in by approval: its rules, and questions whose
// answers travel in the join request's message (packages/lexicons/lexicons/sh/unset/community/joinForm.json). The record is public.
import { sh } from "@unset-sh/lexicons";
import { fitsGraphemes } from "../../shared/graphemes.ts";

const lexicon = sh.unset.community.joinForm;
export const JOIN_FORM_COLLECTION = lexicon.$nsid;
export const JOIN_FORM_KEY = "self";

export const LIMITS = { rules: 10, title: 64, text: 500, questions: 5, question: 120, answer: 250 } as const;

export type JoinRule = { readonly title: string; readonly text?: string };
export type JoinForm = { readonly rules: readonly JoinRule[]; readonly questions: readonly string[] };

const fits = (text: string, most: number) => text !== "" && fitsGraphemes(text, most);

function ruleOf(value: unknown): JoinRule | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { title, text } = value as Record<string, unknown>;
  if (typeof title !== "string" || !fits(title, LIMITS.title)) return undefined;
  if (text !== undefined && (typeof text !== "string" || !fitsGraphemes(text, LIMITS.text))) return undefined;
  return typeof text === "string" && text !== "" ? { title, text } : { title };
}

/** A stored form as shown: each rule and question that breaks the lexicon is left out, never the whole form. */
export function readJoinForm(stored: unknown): JoinForm {
  const record = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  const rules = (Array.isArray(record.rules) ? record.rules : []).flatMap((each) => ruleOf(each) ?? []);
  const questions = (Array.isArray(record.questions) ? record.questions : []).filter(
    (each): each is string => typeof each === "string" && fits(each, LIMITS.question),
  );
  return { rules: rules.slice(0, LIMITS.rules), questions: questions.slice(0, LIMITS.questions) };
}

/** The record an admin's save writes: entries trimmed, empty ones dropped; refused when anything is over a limit. */
export function joinFormRecord(
  form: JoinForm,
): { readonly ok: true; readonly record: Record<string, unknown> } | { readonly ok: false } {
  const rules = form.rules.flatMap((rule) => {
    const title = rule.title.trim();
    const text = rule.text?.trim() ?? "";
    return title === "" ? [] : [text === "" ? { title } : { title, text }];
  });
  const questions = form.questions.map((each) => each.trim()).filter((each) => each !== "");
  if (rules.length > LIMITS.rules || questions.length > LIMITS.questions) return { ok: false };
  if (rules.some((rule) => ruleOf(rule) === undefined)) return { ok: false };
  if (questions.some((each) => !fits(each, LIMITS.question))) return { ok: false };
  const record = { $type: JOIN_FORM_COLLECTION, rules, questions };
  return lexicon.$safeParse(record).success ? { ok: true, record } : { ok: false };
}

const lines = (text: string) => text.replace(/\r\n?/g, "\n");

/** Whether the form asks what the member was shown, in that order. Line ends don't count: a page's form sends its own. */
export const sameQuestions = (now: readonly string[], shown: readonly string[]): boolean =>
  now.length === shown.length && now.every((each, index) => lines(each) === lines(shown[index] ?? ""));

/** The answers to send, trimmed: one for each question, none empty or over the limit. */
export function checkAnswers(
  questions: readonly string[],
  answers: readonly string[] | undefined,
): { readonly ok: true; readonly answers: readonly string[] } | { readonly ok: false } {
  const given = (answers ?? []).map((each) => each.trim());
  if (given.length !== questions.length || !given.every((each) => fits(each, LIMITS.answer))) return { ok: false };
  return { ok: true, answers: given };
}

/** The join request's message: each question on its line with its answer below, blank lines between. */
export function joinMessage(questions: readonly string[], answers: readonly string[]): string | undefined {
  if (questions.length === 0) return undefined;
  return questions.map((question, index) => `${question}\n${answers[index] ?? ""}`).join("\n\n");
}
