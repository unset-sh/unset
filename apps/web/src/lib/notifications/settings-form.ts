// The Settings > Notifications form: each sender sends its name, its two boxes, and what they were when the page was
// drawn, and may ask to follow the default again. A save sends only the senders changed here, and with a reset the
// choice it was drawn over, so a tab left open cannot put back or take away another tab's choice.
import type { NotificationSourceChange } from "#lib/server/accounts/index.ts";

const SOURCE = /^(people|communities|community:did:plc:[a-z2-7]{24}|plugin:[a-z][a-z0-9-]{1,39})$/;
const MAX_SOURCES = 250;

/** What a sender's boxes were when drawn: show then badge, as two digits. */
export const wasOf = (choice: { readonly show: boolean; readonly badge: boolean }): string =>
  `${choice.show ? 1 : 0}${choice.badge ? 1 : 0}`;

/** The changes a posted form asks for, or null for a form this page did not draw. */
export function changesOf(form: FormData): NotificationSourceChange[] | null {
  const sources = form.getAll("source");
  if (sources.length > MAX_SOURCES) return null;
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
