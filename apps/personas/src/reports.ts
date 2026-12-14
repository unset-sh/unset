// What the personas found: one JSON line per bug, a screenshot beside it, and a daily Markdown digest grouped by page.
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

const bugsDir = (stateDir: string) => join(stateDir, "bugs");

export async function recordBug(stateDir: string, bug: BugReport): Promise<void> {
  await mkdir(bugsDir(stateDir), { recursive: true });
  await appendFile(join(bugsDir(stateDir), `${dayOf(new Date(bug.at))}.jsonl`), `${JSON.stringify(bug)}\n`);
}

export const screenshotPath = (stateDir: string, persona: string, at: Date) =>
  join(bugsDir(stateDir), "shots", `${at.toISOString().replace(/[:.]/g, "-")}-${persona}.png`);

async function bugsOn(stateDir: string, day: string): Promise<BugReport[]> {
  try {
    const lines = (await readFile(join(bugsDir(stateDir), `${day}.jsonl`), "utf8")).split("\n");
    return lines.filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as BugReport);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The day's digest: bugs grouped by page, the same title from several personas counted once. */
export function digestOf(day: string, bugs: readonly BugReport[]): string {
  if (bugs.length === 0) return `# Persona findings, ${day}\n\nNothing was reported.\n`;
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
  return `# Persona findings, ${day}\n\n${bugs.length} reports on ${byPath.size} pages.\n\n${sections.join("\n\n")}\n`;
}

export async function writeDigest(stateDir: string, day: string): Promise<string> {
  const path = join(stateDir, "digests", `${day}.md`);
  await mkdir(join(stateDir, "digests"), { recursive: true });
  await writeFile(path, digestOf(day, await bugsOn(stateDir, day)));
  return path;
}
