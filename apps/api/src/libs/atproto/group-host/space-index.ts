// The group host's index of one of a group's spaces (org.atgrp.internal.listSpaceRecords), read whole. The host asks the
// space's policy again for every page. A page it cannot give, or gives in a shape its lexicon does not have, fails the
// read: taken for the end, it would show a tab without some of its cards, and save the page over without them.
import { BodyTooLargeError } from "@unset-sh/server-kit";
import type { MemberFailure } from "../../../modules/communities/contracts.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { Fetch } from "../../egress/index.ts";
import { pagesOf } from "../listing.ts";

export const LIST_RECORDS = "org.atgrp.internal.listSpaceRecords";
/** How long the host has for one answer to a member, every page of it and their PDS's signature included. */
const ANSWER_WITHIN_MS = 10_000;

/** When a read begun now must be over. */
export const answerDeadline = () => AbortSignal.timeout(ANSWER_WITHIN_MS);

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

const isIndexed = (entry: unknown): boolean => {
  const { uri, repo, cid } = (entry ?? {}) as Record<string, unknown>;
  return typeof uri === "string" && typeof repo === "string" && typeof cid === "string";
};

/** `text` when it is a page as the lexicon has it. listing.ts takes a cursor that is no text for the last page. */
function page(text: string): string {
  const { records, cursor } = JSON.parse(text) as { records?: unknown; cursor?: unknown };
  if (!Array.isArray(records) || !records.every(isIndexed)) throw new Error("The host answered no list of records");
  if (cursor !== undefined && typeof cursor !== "string") throw new Error("The host answered a cursor that is none");
  return text;
}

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
 * Hands `take` each page of `collection` in `space`, newest first, until the last or until it answers false. `no_space`:
 * the group has no such space.
 */
export async function readIndex(
  index: SpaceIndex,
  at: { readonly group: Did; readonly space: string; readonly collection: string },
  take: (records: readonly IndexedRecord[]) => boolean | void,
): Promise<MemberFailure | "no_space" | undefined> {
  const ask = async (query: { readonly limit: number; readonly cursor?: string }) => {
    const { limit, ...cursor } = query;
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
      if (error instanceof BodyTooLargeError) throw error;
      throw new NoPage("host_unreachable");
    }
    if (response.ok) return page(text);
    const error = errorOf(text);
    throw new NoPage(refusal(response.status, error), error);
  };
  try {
    for await (const records of pagesOf("records", ask))
      if (take(records as unknown as readonly IndexedRecord[]) === false) return undefined;
    return undefined;
  } catch (error) {
    if (!(error instanceof NoPage)) return "failed";
    return error.error === "NotFound" ? "no_space" : error.failure;
  }
}
