// What the personas found and thought: one JSON line per bug, with a screenshot beside it, one per idea, wish, question or
// pain point, and a daily Markdown digest of both.
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dayOf } from "./files.ts";

export type BugReport = {
  readonly at: string;
  readonly persona: string;
  /** `persona` when they noted it, `page` when the page itself reported an error. */
  readonly source: "persona" | "page";
  readonly path: string;
  readonly title: string;
  readonly whatHappened: string;
  readonly expected: string;
  readonly steps: readonly string[];
  readonly screenshot: string | null;
};

export const THOUGHTS = {
  feature_request: "Features they asked for",
  missing: "Things they found missing",
  pain_point: "Pain points",
  confusion: "What confused them",
  question: "Questions",
  idea: "Ideas",
  like: "What they liked",
} as const;
export type ThoughtKind = keyof typeof THOUGHTS;

export type Thought = {
  readonly at: string;
  readonly persona: string;
  readonly kind: ThoughtKind;
  readonly path: string;
  readonly text: string;
};

const bugsDir = (stateDir: string) => join(stateDir, "bugs");
const thoughtsDir = (stateDir: string) => join(stateDir, "thoughts");

export async function recordThought(stateDir: string, thought: Thought): Promise<void> {
  await mkdir(thoughtsDir(stateDir), { recursive: true });
  await appendFile(join(thoughtsDir(stateDir), `${dayOf(new Date(thought.at))}.jsonl`), `${JSON.stringify(thought)}\n`);
}

export async function recordBug(stateDir: string, bug: BugReport): Promise<void> {
  await mkdir(bugsDir(stateDir), { recursive: true });
  await appendFile(join(bugsDir(stateDir), `${dayOf(new Date(bug.at))}.jsonl`), `${JSON.stringify(bug)}\n`);
}

export const screenshotPath = (stateDir: string, persona: string, at: Date) =>
  join(bugsDir(stateDir), "shots", `${at.toISOString().replace(/[:.]/g, "-")}-${persona}.png`);

async function linesOf<T>(dir: string, day: string): Promise<T[]> {
  try {
    const lines = (await readFile(join(dir, `${day}.jsonl`), "utf8")).split("\n");
    return lines.filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function thoughtsSection(thoughts: readonly Thought[]): string {
  return (Object.entries(THOUGHTS) as [ThoughtKind, string][])
    .map(([kind, heading]) => {
      const these = thoughts.filter((thought) => thought.kind === kind);
      return these.length === 0
        ? ""
        : `## ${heading}\n\n${these.map((thought) => `- ${thought.text} (${thought.persona}, ${thought.path})`).join("\n")}\n\n`;
    })
    .join("");
}

/** The day's digest: bugs grouped by page, the same title from several personas counted once, then their thoughts. */
export function digestOf(day: string, bugs: readonly BugReport[], thoughts: readonly Thought[] = []): string {
  const title = `# Persona findings, ${day}\n\n`;
  if (bugs.length === 0)
    return thoughts.length === 0
      ? `${title}Nothing was reported.\n`
      : `${title}No bugs.\n\n${thoughtsSection(thoughts)}`;
  const byPath = new Map<string, BugReport[]>();
  for (const bug of bugs) byPath.set(bug.path, [...(byPath.get(bug.path) ?? []), bug]);
  const sections = [...byPath.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, found]) => {
      const byTitle = new Map<string, BugReport[]>();
      for (const bug of found)
        byTitle.set(bug.title.toLowerCase(), [...(byTitle.get(bug.title.toLowerCase()) ?? []), bug]);
      const items = [...byTitle.values()].map((same) => {
        const first = same[0] as BugReport;
        const who = [...new Set(same.map((bug) => bug.persona))].join(", ");
        const shot = first.screenshot === null ? "" : `\n  Screenshot: ${first.screenshot}`;
        return `- **${first.title}** (${who}${same.length > 1 ? `, ${same.length} times` : ""}, ${first.source})\n  ${first.whatHappened} Expected: ${first.expected}\n  Steps: ${first.steps.slice(-5).join(" / ")}${shot}`;
      });
      return `## ${path}\n\n${items.join("\n")}`;
    });
  return `${title}${bugs.length} reports on ${byPath.size} pages.\n\n${sections.join("\n\n")}\n\n${thoughtsSection(thoughts)}`;
}

export async function writeDigest(stateDir: string, day: string): Promise<string> {
  const path = join(stateDir, "digests", `${day}.md`);
  await mkdir(join(stateDir, "digests"), { recursive: true });
  const bugs = await linesOf<BugReport>(bugsDir(stateDir), day);
  await writeFile(path, digestOf(day, bugs, await linesOf<Thought>(thoughtsDir(stateDir), day)));
  return path;
}
