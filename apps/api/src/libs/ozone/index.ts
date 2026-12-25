// The picture check through our Ozone (deploy/services/ozone). Ozone judges no pixels: it holds what our moderators
// labelled. A picture is refused while its record or its owner's account carries an active blocking label from our
// moderation service; a new picture shows until one is applied. The labels are read with the public
// `com.atproto.label.queryLabels`, so the check holds no moderator credential. Ozone takes exact URIs only (a wildcard
// is refused), and a takedown writes `!takedown` or `!suspend` on its subject.
import { com } from "@unset-sh/lexicons/atproto";
import type { PictureCheck } from "../../modules/image/upload.ts";
import { withinTime } from "../../shared/change-time.ts";
import { type DidString, publicClient } from "../atproto/pds/repo-client.ts";
import type { Fetch } from "../egress/index.ts";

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

/** Fewer labels than this are read whole; a picture with more is not answered (fails closed). */
const LIMIT = 250;
/** The time every page of one answer has together. */
const ANSWER_WITHIN_MS = 2_000;

type Label = com.atproto.label.defs.Label;

/**
 * The label values in force from `source` on `subjects`: for each subject and value the latest label counts, and a
 * negation or an expired label ends it. Undefined when a label's times cannot be read.
 */
export function activeLabels(
  labels: readonly Label[],
  source: string,
  subjects: readonly string[],
  now: Date,
): Set<string> | undefined {
  const latest = new Map<string, Label>();
  for (const label of labels) {
    if (label.src !== source || !subjects.includes(label.uri)) continue;
    if ([label.cts, label.exp ?? label.cts].some((time) => Number.isNaN(Date.parse(time)))) return undefined;
    const key = `${label.uri} ${label.val}`;
    const kept = latest.get(key);
    if (kept === undefined || Date.parse(label.cts) > Date.parse(kept.cts)) latest.set(key, label);
  }
  const active = new Set<string>();
  for (const { val, neg, exp } of latest.values()) {
    const expired = exp !== undefined && Date.parse(exp) <= now.getTime();
    if (neg !== true && !expired) active.add(val);
  }
  return active;
}

/**
 * Every label Ozone holds from `source` on `subjects`, or undefined when that is not certain. Ozone 0.10.9 gives a
 * cursor with every page that has a label, a short one too, so the last page is the one without
 * (@atproto/ozone dist/api/label/queryLabels.js:41). It does not order its rows, so a full page may skip some: LIMIT is
 * the size of one page, and as many labels are no answer.
 */
async function allLabels(
  fetch: Fetch,
  origin: string,
  source: string,
  subjects: string[],
  signal: AbortSignal,
): Promise<Label[] | undefined> {
  const client = publicClient(fetch, new URL(origin));
  const labels: Label[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const { body } = await client.xrpc(com.atproto.label.queryLabels, {
      params: {
        uriPatterns: subjects,
        sources: [source as DidString],
        limit: LIMIT,
        ...(cursor === undefined ? {} : { cursor }),
      },
      signal,
    });
    labels.push(...body.labels);
    if (labels.length >= LIMIT) return undefined;
    cursor = body.cursor;
    if (cursor !== undefined && (body.labels.length === 0 || seen.has(cursor))) return undefined;
    if (cursor !== undefined) seen.add(cursor);
  } while (cursor !== undefined);
  return labels;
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
  readonly withinMs?: number;
}): PictureCheck {
  const { origin, source, fetch, now = () => new Date(), withinMs = ANSWER_WITHIN_MS } = options;
  return async (owner, _bytes, record) => {
    const subjects = record === undefined ? [owner] : [owner, record];
    try {
      const labels = await allLabels(fetch, origin, source, subjects, withinTime(withinMs));
      const active = labels && activeLabels(labels, source, subjects, now());
      if (active === undefined) return "unavailable";
      return [...active].some((value) => BLOCKING.has(value)) ? "refused" : "clear";
    } catch {
      // A refusal of the egress guard (time, size, type), Ozone's own, or an answer that breaks the lexicon.
      return "unavailable";
    }
  };
}
