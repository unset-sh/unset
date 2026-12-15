// A community's Activity: who joined, from the membership records in its members space, and, for whoever admits
// people, who is asking to join. Newest first, a page at a time.
import type { Did } from "../identity/index.ts";

export const ACTIVITY_PAGE = 50;

export type ActivityEntry =
  | { readonly kind: "joined"; readonly did: Did; readonly handle?: string; readonly at: string }
  | {
      readonly kind: "asked";
      readonly did: Did;
      readonly handle?: string;
      readonly at: string;
      readonly message?: string;
    };

export type ActivityPage = { readonly entries: readonly ActivityEntry[]; readonly cursor?: string };

const keyOf = (entry: ActivityEntry) => `${entry.at}|${entry.kind}|${entry.did}`;

/** Every entry, newest first; past `cursor` (the last key of a page before) only those that follow it. */
export function activityPage(entries: readonly ActivityEntry[], cursor?: string, limit = ACTIVITY_PAGE): ActivityPage {
  const sorted = [...entries].sort((a, b) => (keyOf(a) < keyOf(b) ? 1 : keyOf(a) > keyOf(b) ? -1 : 0));
  const rest = cursor === undefined ? sorted : sorted.filter((entry) => keyOf(entry) < cursor);
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return rest.length > limit && last !== undefined ? { entries: page, cursor: keyOf(last) } : { entries: page };
}

/** The entries from who joined, named by the member list's handles, and the requests waiting; a request whose time
 * cannot be read is left out. */
export function activityEntries(
  joined: readonly { readonly did: Did; readonly createdAt: string }[],
  members: readonly { readonly did: Did; readonly handle?: string }[],
  requests: readonly {
    readonly did: Did;
    readonly handle?: string;
    readonly createdAt: string;
    readonly message?: string;
  }[],
): ActivityEntry[] {
  const handles = new Map(
    members.flatMap((member) => (member.handle === undefined ? [] : [[member.did, member.handle] as const])),
  );
  return [
    ...joined.map(({ did, createdAt }) => {
      const handle = handles.get(did);
      return { kind: "joined" as const, did, at: createdAt, ...(handle === undefined ? {} : { handle }) };
    }),
    ...requests.flatMap(({ did, handle, createdAt, message }) => {
      const at = Date.parse(createdAt);
      if (Number.isNaN(at)) return [];
      return [
        {
          kind: "asked" as const,
          did,
          at: new Date(at).toISOString(),
          ...(handle === undefined ? {} : { handle }),
          ...(message === undefined ? {} : { message }),
        },
      ];
    }),
  ];
}
