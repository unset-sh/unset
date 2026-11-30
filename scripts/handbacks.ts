// Records whether a specialist handed its job back, so the real misroute rate can be measured.
//
//   Hook (SubagentStop, see .claude/settings.json): bun scripts/handbacks.ts log   (reads the hook's JSON on stdin)
//   Report:                                          bun scripts/handbacks.ts report
//
// Every finished subagent adds one line to .agents/artifacts/handbacks.jsonl (gitignored). The line holds the
// agent type, whether its last message was a handback, and the role and reason it named. It never holds the task
// or any other text. The hook always exits 0: a logging problem must not stop a session.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export const LOG = ".agents/artifacts/handbacks.jsonl";
const HANDBACK = /^HANDBACK:\s*([a-z][a-z0-9-]*)(?=\s|[—–])\s*(?:[—–-]\s*)?([^\n]*)/;

export interface Entry {
  at: string;
  session: string;
  agent: string;
  handback: boolean;
  to?: string;
  reason?: string;
}

/** The handback a message makes, or null when the message is a normal result. */
export function parseHandback(message: string): { to: string; reason: string } | null {
  const hit = HANDBACK.exec(message.trim());
  return hit ? { to: hit[1] as string, reason: (hit[2] as string).trim().slice(0, 200) } : null;
}

/** One log entry from the hook's stdin JSON, or null when the event is not a finished subagent. */
export function entryFrom(input: unknown, now = new Date()): Entry | null {
  if (typeof input !== "object" || input === null) return null;
  const e = input as Record<string, unknown>;
  if (typeof e.agent_type !== "string" || e.agent_type === "") return null;
  const hand = typeof e.last_assistant_message === "string" ? parseHandback(e.last_assistant_message) : null;
  return {
    at: now.toISOString(),
    session: typeof e.session_id === "string" ? e.session_id : "",
    agent: e.agent_type,
    handback: hand !== null,
    ...(hand ?? {}),
  };
}

/** Runs, handbacks and rate per agent, and where the handbacks went. */
export function summarise(entries: readonly Entry[]) {
  const by = new Map<string, { runs: number; handbacks: number; to: Map<string, number> }>();
  for (const e of entries) {
    const row = by.get(e.agent) ?? { runs: 0, handbacks: 0, to: new Map<string, number>() };
    row.runs += 1;
    if (e.handback) {
      row.handbacks += 1;
      row.to.set(e.to ?? "?", (row.to.get(e.to ?? "?") ?? 0) + 1);
    }
    by.set(e.agent, row);
  }
  return [...by.entries()]
    .map(([agent, r]) => ({
      agent,
      runs: r.runs,
      handbacks: r.handbacks,
      rate: Math.round((r.handbacks / r.runs) * 1000) / 1000,
      to: Object.fromEntries(r.to),
    }))
    .sort((a, b) => b.runs - a.runs);
}

function readLog(): Entry[] {
  if (!existsSync(LOG)) return [];
  return readFileSync(LOG, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "log") {
    try {
      const entry = entryFrom(JSON.parse(await Bun.stdin.text()));
      if (entry) {
        mkdirSync(dirname(LOG), { recursive: true });
        appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
      }
    } catch {
      // A logging problem never stops a session.
    }
  } else if (mode === "report") {
    process.stdout.write(`${JSON.stringify(summarise(readLog()), null, 2)}\n`);
  } else {
    process.stderr.write("usage: bun scripts/handbacks.ts log|report\n");
    process.exitCode = 1;
  }
}
