// The picture check through our Ozone (deploy/services/ozone), Alex's choice for now (2026-12-02). Ozone judges no
// pixels: it holds what our moderators labelled. A picture is refused while its record or its owner's account carries
// an active blocking label from our moderation service; a new picture shows until one is applied. The labels are read
// with the public `com.atproto.label.queryLabels`, so the check holds no moderator credential. Checked against Ozone
// 0.10.9: exact URIs only (a wildcard is refused), and a takedown writes `!takedown` or `!suspend` on its subject
// (@atproto/ozone dist/mod-service/index.js TAKEDOWN_LABEL, SUSPEND_LABEL).
import type { Fetch } from "../egress/index.ts";
import type { PictureCheck } from "../../domains/image/upload.ts";

/** Labels that keep a picture from being added or served: takedowns, hide, and adult or graphic content. */
export const BLOCKING: ReadonlySet<string> = new Set([
  "!takedown",
  "!suspend",
  "!hide",
  "porn",
  "sexual",
  "nudity",
  "graphic-media",
]);

/** The most labels asked for in one answer; a subject with more is not answered (fails closed). */
const LIMIT = 250;

type Label = { src: string; uri: string; val: string; neg: boolean; cts: string; exp: string | undefined };

function labelOf(value: unknown): Label | null {
  if (typeof value !== "object" || value === null) return null;
  const { src, uri, val, neg, cts, exp } = value as Record<string, unknown>;
  if (typeof src !== "string" || typeof uri !== "string" || typeof val !== "string" || typeof cts !== "string") {
    return null;
  }
  if ((neg !== undefined && typeof neg !== "boolean") || (exp !== undefined && typeof exp !== "string")) return null;
  return { src, uri, val, neg: neg === true, cts, exp };
}

/**
 * The label values in force from `source` in one queryLabels answer: for each subject and value the latest label
 * counts, and a negation or an expired label ends it. Null when the answer is out of contract or may be cut short.
 */
export function activeLabels(body: unknown, source: string, now: Date): Set<string> | null {
  const labels = (body as { labels?: unknown } | null)?.labels;
  if (!Array.isArray(labels) || labels.length >= LIMIT) return null;
  const latest = new Map<string, Label>();
  for (const value of labels) {
    const label = labelOf(value);
    if (label === null) return null;
    if (label.src !== source) continue;
    const key = `${label.uri} ${label.val}`;
    const kept = latest.get(key);
    if (kept === undefined || Date.parse(label.cts) > Date.parse(kept.cts)) latest.set(key, label);
  }
  const active = new Set<string>();
  for (const label of latest.values()) {
    const expired = label.exp !== undefined && Date.parse(label.exp) <= now.getTime();
    if (!label.neg && !expired) active.add(label.val);
  }
  return active;
}

/**
 * `PictureCheck` against Ozone at `origin`, trusting only labels from `source` (the moderation service's DID). Asks
 * about the owner's account and, for a served picture, its record.
 */
export function createOzoneCheck(options: {
  readonly origin: string;
  readonly source: string;
  readonly fetch: Fetch;
  readonly now?: () => Date;
}): PictureCheck {
  const now = options.now ?? (() => new Date());
  return async (owner, _bytes, record) => {
    const url = new URL("/xrpc/com.atproto.label.queryLabels", options.origin);
    const query = new URLSearchParams({ sources: options.source, limit: String(LIMIT) });
    query.append("uriPatterns", owner);
    if (record !== undefined) query.append("uriPatterns", record);
    url.search = query.toString();
    try {
      const response = await options.fetch(url.href);
      if (response.status !== 200) return "unavailable";
      const active = activeLabels(await response.json(), options.source, now());
      if (active === null) return "unavailable";
      return [...active].some((value) => BLOCKING.has(value)) ? "refused" : "clear";
    } catch {
      // A refusal of the egress guard (time, size, type) or a body that is not JSON.
      return "unavailable";
    }
  };
}
