// The Settings > Notifications form: each sender sends its name, its two boxes, and what they were when the page was
// drawn, and may ask to follow the default again. A save sends only the senders changed here, and with a reset the
// choice it was drawn over, so a tab left open cannot put back or take away another tab's choice.
import type { NotificationSourceChange } from "#lib/server/accounts/index.ts";

const SOURCE = /^(people|communities|community:did:plc:[a-z2-7]{24}|plugin:[a-z][a-z0-9-]{1,39})$/;

/** What a sender's boxes were when drawn: show then badge, as two digits. */
export const wasOf = (choice: { readonly show: boolean; readonly badge: boolean }): string =>
  `${choice.show ? 1 : 0}${choice.badge ? 1 : 0}`;

/**
 * Senders with boxes on one page at most, whose one form has to fit in what the route takes (lib/server/http/routes.ts,
 * 32 KiB) with every box and reset ticked, and in the 100 changes the API takes at once.
 */
export const SENDERS_PER_PAGE = 100;

/** Which part of a list too long for one page is drawn; `previous` and `next` are senders in the parts beside it. */
export type Part = {
  readonly from: number;
  readonly to: number;
  readonly total: number;
  readonly previous: string | null;
  readonly next: string | null;
};

/**
 * The part of the senders that `at`, any sender in it, names: the first when it names none of them. Locked ones, which
 * the form does not send, come with the first part. `part` is null when they all fit on one page.
 */
export function partOf<S extends { readonly source: string; readonly locked: boolean }>(
  all: readonly S[],
  at: string | null,
): { readonly sources: S[]; readonly part: Part | null } {
  const editable = all.filter(({ locked }) => !locked);
  if (editable.length <= SENDERS_PER_PAGE) return { sources: [...all], part: null };
  const found = editable.findIndex(({ source }) => source === at);
  const start = found < 0 ? 0 : found - (found % SENDERS_PER_PAGE);
  const end = Math.min(start + SENDERS_PER_PAGE, editable.length);
  const first = start === 0;
  return {
    sources: [...(first ? all.filter(({ locked }) => locked) : []), ...editable.slice(start, end)],
    part: {
      from: start + 1,
      to: end,
      total: editable.length,
      previous: first ? null : (editable[start - SENDERS_PER_PAGE]?.source ?? null),
      next: editable[end]?.source ?? null,
    },
  };
}

/**
 * The changes a posted form asks for, or null for a form this page did not draw. `outdated`: it names more senders than
 * one page has, as a page opened before the list came in parts does.
 */
export function changesOf(form: FormData): NotificationSourceChange[] | "outdated" | null {
  const sources = form.getAll("source");
  if (sources.length > SENDERS_PER_PAGE) return "outdated";
  const changes: NotificationSourceChange[] = [];
  for (const source of new Set(sources)) {
    if (typeof source !== "string" || !SOURCE.test(source)) return null;
    const was = form.get(`was:${source}`);
    if (typeof was !== "string" || !/^[01]{2}$/.test(was)) return null;
    if (form.has(`reset:${source}`)) {
      changes.push({ source, reset: true, was: { show: was[0] === "1", badge: was[1] === "1" } });
      continue;
    }
    const show = form.has(`show:${source}`);
    const badge = form.has(`badge:${source}`);
    const change = {
      source,
      ...(show === (was[0] === "1") ? {} : { show }),
      ...(badge === (was[1] === "1") ? {} : { badge }),
    };
    if (Object.keys(change).length > 1) changes.push(change);
  }
  return changes;
}
