// A persona's memory between visits: the people they know, what they want next, the parts of unset they have seen,
// questions still open, and their last few diary entries.
// The tester's state directory is its only home; it is a test fixture, never product data.
import { join } from "node:path";
import { readJson, writeJson } from "./files.ts";
import type { Persona } from "./persona.ts";

export type DiaryEntry = { readonly at: string; readonly text: string };
export type Memory = {
  /** Name to how they feel about that person. */
  readonly people: Readonly<Record<string, string>>;
  /** Name to the handle they found that person under. */
  readonly handles: Readonly<Record<string, string>>;
  readonly goals: readonly string[];
  /** Places on unset they have been, as `placeOf` names them, oldest first. */
  readonly seen: readonly string[];
  readonly questions: readonly string[];
  readonly diary: readonly DiaryEntry[];
};

export const DIARY_KEPT = 10;
export const GOALS_KEPT = 6;
const SEEN_KEPT = 80;
const QUESTIONS_KEPT = 8;

export function firstMemory(persona: Persona, cast: readonly Persona[]): Memory {
  const known = persona.knows.flatMap((tie) => {
    const other = cast.find((member) => member.id === tie.persona);
    return other === undefined ? [] : [[other.name, tie.tie] as const];
  });
  return {
    people: Object.fromEntries(known),
    handles: {},
    goals: persona.wants.slice(0, GOALS_KEPT),
    seen: [],
    questions: [],
    diary: [],
  };
}

const pathOf = (stateDir: string, id: string) => join(stateDir, "memory", `${id}.json`);

export async function loadMemory(stateDir: string, persona: Persona, cast: readonly Persona[]): Promise<Memory> {
  const first = firstMemory(persona, cast);
  const saved = await readJson<Partial<Memory>>(pathOf(stateDir, persona.id));
  return saved === null ? first : { ...first, ...saved };
}

export const saveMemory = (stateDir: string, id: string, memory: Memory) => writeJson(pathOf(stateDir, id), memory);

export type Reflection = {
  readonly diary: string;
  readonly people: readonly {
    readonly name: string;
    readonly feeling: string;
  }[];
  readonly handles: readonly {
    readonly name: string;
    readonly handle: string;
  }[];
  readonly goals: readonly string[];
  /** Questions still open; left out, the old ones stay. */
  readonly questions?: readonly string[];
};

/** Memory after a visit: the new entry kept with the last few, people and handles merged, goals replaced. */
export function remember(memory: Memory, reflection: Reflection, at: Date): Memory {
  return {
    ...memory,
    people: {
      ...memory.people,
      ...Object.fromEntries(reflection.people.map((p) => [p.name, p.feeling])),
    },
    handles: {
      ...memory.handles,
      ...Object.fromEntries(reflection.handles.map((h) => [h.name, h.handle])),
    },
    goals: reflection.goals.length > 0 ? reflection.goals.slice(0, GOALS_KEPT) : memory.goals,
    questions: reflection.questions === undefined ? memory.questions : reflection.questions.slice(0, QUESTIONS_KEPT),
    diary: [...memory.diary, { at: at.toISOString(), text: reflection.diary }].slice(-DIARY_KEPT),
  };
}

const BLURRED = /[.:@]|\d.*\d.*\d/u;

/** A page's path as a place: segments that name one member, community or record become "…". */
export function placeOf(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => (!BLURRED.test(segment) ? segment : segment.startsWith("@") ? "@…" : "…"))
    .join("/");
}

export function sawPlaces(memory: Memory, places: Iterable<string>): Memory {
  return { ...memory, seen: [...new Set([...memory.seen, ...places])].slice(-SEEN_KEPT) };
}

export function askedQuestion(memory: Memory, question: string): Memory {
  return { ...memory, questions: [...memory.questions, question].slice(-QUESTIONS_KEPT) };
}
