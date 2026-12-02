// The pure parts of the prompt router, kept free of the SDK so Bun can test them.

export type Tier = "haiku" | "sonnet" | "opus";

export interface Suggestion {
  /** Where the suggestion came from: the fitted Jev head, or the Sonnet fallback below the gate. */
  source: "jev" | "fallback" | "jev-low-confidence";
  specialists: string[];
  tier: Tier;
  /** The head's own confidence in the roles and in the tier. */
  roleConf: number;
  tierConf: number;
  /** Why the Sonnet fallback gave no answer, when it did not. */
  fallbackError?: string;
}

// A prompt that matches any of these is never sent. A false match only skips one advisory note, so the patterns lean wide.
// shortcut: a value after a space (`POSTGRES_PASSWORD hunter2`) is not caught, since prose names these variables the
// same way; catch it if such prompts turn up in the router log.
const SECRET = new RegExp(
  [
    "-----BEGIN [A-Z ]*PRIVATE KEY-----",
    "\\b(?:sk|pk|ghp|gho|ghs|github_pat|xox[abp]|AKIA|AIza)[-_A-Za-z0-9]{16,}",
    // password: x, PGPASSWORD=x, DB_PASSWORD=x, client_secret=x, API_KEY=x, auth_token: x. No leading \b, so the word
    // may sit at the end of a longer name.
    "(?:passw(?:or)?d|pwd)[\"']?\\s*[:=]\\s*\\S+",
    // A named secret needs a value of six characters or more, so "keep the token: short" still routes.
    "(?:secret|token|api[-_]?key|access[-_]?key|_key)[\"']?\\s*[:=]\\s*[\"']?[^\\s\"']{6,}",
    // Credentials in a URL: postgres://user:pass@host, https://user:pass@host.
    "\\b[a-z][a-z0-9+.-]*://[^\\s/@:]*:[^\\s/@]+@",
    "\\beyJ[\\w-]{8,}\\.[\\w-]{8,}\\.",
    "\\bBearer\\s+[A-Za-z0-9._-]{20,}",
  ].join("|"),
  "i",
);

/** Whether a prompt is worth routing: a real task, not a command, a notification or something holding a secret. */
export function shouldRoute(prompt: string): boolean {
  const text = prompt.trim();
  if (text.length < 20 || text.startsWith("/") || text.startsWith("<")) return false;
  return !SECRET.test(text);
}

const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#34;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

/**
 * The task inside a prompt. A project thread's prompt is a wake: harness XML around the person's message and the
 * coordinator's note. Only those texts are the task; the rest is markup and context that must not reach Jev.
 * A prompt that is not markup comes back unchanged; markup with no message or note gives "".
 */
export function taskText(prompt: string): string {
  const text = prompt.trim();
  if (!text.startsWith("<")) return text;
  const parts = [
    ...text.matchAll(/<message\b[^>]*\bfrom="human"[^>]*>([\s\S]*?)<\/message>/g),
    ...text.matchAll(/<cited\b[^>]*>([\s\S]*?)<\/cited>/g),
    ...text.matchAll(/<note>([\s\S]*?)<\/note>/g),
  ].map((m) => m[1].replace(/&(?:lt|gt|quot|amp|#34|#39);/g, (e) => ENTITIES[e]).trim());
  return parts.filter(Boolean).join("\n\n");
}

/**
 * Reads the fallback model's one-line JSON answer, or null when it is not a valid pick from the known roles.
 * An unknown helper is dropped; an unknown lead rejects the answer, since the lead is the pick that matters.
 */
export function parseFallback(text: string, roles: readonly string[]): { specialists: string[]; tier: Tier } | null {
  const json = /\{[^{}]*\}/.exec(text)?.[0];
  if (!json) return null;
  try {
    const v = JSON.parse(json) as { specialists?: unknown; tier?: unknown };
    if (!Array.isArray(v.specialists) || !v.specialists.every((r) => typeof r === "string")) return null;
    if (v.specialists.length > 0 && !roles.includes(v.specialists[0])) return null;
    if (v.tier !== "haiku" && v.tier !== "sonnet" && v.tier !== "opus") return null;
    return { specialists: v.specialists.filter((r) => roles.includes(r)), tier: v.tier };
  } catch {
    return null;
  }
}

/** A note that says "no specialist, haiku" tells the session nothing, so it is skipped. */
export function worthSaying(s: Suggestion): boolean {
  return !(s.specialists.length === 0 && s.tier === "haiku");
}

/** The advisory note the prompt hook adds to the session. */
export function renderContext(s: Suggestion): string {
  const roles =
    s.specialists.length === 0
      ? "no specialist needed"
      : `lead \`${s.specialists[0]}\`${
          s.specialists.length > 1
            ? `, helpers ${s.specialists
                .slice(1)
                .map((r) => `\`${r}\``)
                .join(", ")}`
            : ""
        }`;
  return [
    `Router suggestion (advisory, ${s.source}${s.source === "fallback" ? "" : `, confidence roles ${s.roleConf.toFixed(2)} / tier ${s.tierConf.toFixed(2)}`}): ${roles}; model tier ${s.tier}.`,
    "Ignore it when it looks wrong. If you pass a job to a specialist, tell it to reply `HANDBACK: <role> — <reason>` and stop when the job is not its role.",
  ].join(" ");
}
