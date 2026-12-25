// The group host's index of one of a group's spaces (org.atgrp.internal.listSpaceRecords), read whole. The host asks the
// space's policy again for every page. A page it cannot give, or gives in a shape its lexicon does not have, fails the
// read: taken for the end, it would show a tab without some of its cards, and save the page over without them.
import type { MemberFailure } from "../../../modules/communities/contracts.ts";
import { withinTime } from "../../../shared/change-time.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { Fetch } from "../../egress/index.ts";
import type { Json } from "../as-sent.ts";
import { charge, isTooLarge, listingAllowance, type PageQuery, pagesOf } from "../listing.ts";

export const LIST_RECORDS = "org.atgrp.internal.listSpaceRecords";
/** How long the host has for one answer to a member, every page of it and their PDS's signature included. */
const ANSWER_WITHIN_MS = 10_000;

/** When a read begun now must be over. */
export const answerDeadline = () => withinTime(ANSWER_WITHIN_MS);

export type IndexedRecord = {
  readonly uri: string;
  readonly repo: string;
  readonly cid: string;
  readonly value?: unknown;
};

/** Why a page was not read; `error` is the host's name for its refusal. */
class NoPage extends Error {
  readonly failure: MemberFailure;
  readonly error: unknown;
  constructor(failure: MemberFailure, error?: unknown) {
    super("The host gave no page");
    this.failure = failure;
    this.error = error;
  }
}

const isIndexed = ({ uri, repo, cid }: Json): boolean =>
  typeof uri === "string" && typeof repo === "string" && typeof cid === "string";

const refusal = (status: number, error: unknown): MemberFailure => {
  if (status >= 500) return "host_unreachable";
  return error === "NotAuthorized" || error === "Forbidden" ? "forbidden" : "failed";
};

function errorOf(text: string): unknown {
  try {
    return (JSON.parse(text) as { error?: unknown } | null)?.error;
  } catch {
    // A proxy's page, or nothing: the status alone says what happened.
    return undefined;
  }
}

export type SpaceIndex = {
  readonly fetch: Fetch;
  /** The host's public URL. */
  readonly url: URL;
  /** Service auth for `LIST_RECORDS`, of whoever reads. */
  readonly bearer: string;
  readonly deadline: AbortSignal;
};

/**
 * Hands `take` each page of `collection` in `space`, newest first, until the last or until it answers false, or the one
 * record `uri` names, if it is there. `no_space`: the group has no such space, as the first page says it. On a later page
 * the same answer means that the space went while it was read, which is a failure.
 */
export async function readIndex(
  index: SpaceIndex,
  at: { readonly group: Did; readonly space: string } & ({ readonly collection: string } | { readonly uri: string }),
  take: (records: readonly IndexedRecord[]) => boolean | void,
): Promise<MemberFailure | "no_space" | undefined> {
  const left = listingAllowance();
  let begun = false;
  const ask = async ({ limit, ...cursor }: PageQuery) => {
    const params = new URLSearchParams({ ...at, limit: String(limit), ...cursor });
    let response: Response;
    let text: string;
    try {
      response = await index.fetch(new URL(`/xrpc/${LIST_RECORDS}?${params.toString()}`, index.url), {
        headers: { authorization: `Bearer ${index.bearer}` },
        signal: index.deadline,
      });
      text = await response.text();
    } catch (error) {
      // listing.ts asks for fewer records after an answer that was too large.
      if (isTooLarge(error)) throw error;
      throw new NoPage("host_unreachable");
    }
    if (!response.ok) {
      const error = errorOf(text);
      throw new NoPage(refusal(response.status, error), error);
    }
    const { records, cursor: next } = (await (await charge(new Response(text), left)).json()) as Json;
    return { entries: records, cursor: next };
  };
  try {
    for await (const records of pagesOf(ask, isIndexed, left)) {
      begun = true;
      if (take(records as unknown as readonly IndexedRecord[]) === false) return undefined;
    }
    return undefined;
  } catch (error) {
    if (!(error instanceof NoPage)) return "failed";
    return error.error === "NotFound" && !begun ? "no_space" : error.failure;
  }
}
