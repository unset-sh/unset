// How the jobs that check the index ask members' PDSes (index-comparison.ts, index-confirmation.ts): whose turn it is, a
// whole repo, and what becomes of the records nobody is shown yet.
import type { Limit, Unconfirmed } from "../postgres/appview-ingest.ts";
import type { ComparisonDue } from "../postgres/comparison-due.ts";
import type { PublicRepos } from "../atproto/pds/page-store.ts";
import { type PublicRepo, readPublicRepo, readSingly, type RepoFailure } from "../atproto/pds/public-repo.ts";
import { isMainPage } from "./event.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";

/** The run that looks for accounts due out of turn. */
export const DUE = "due";
/**
 * When it looks: every ten seconds, and as a copy of the API starts. That may be right before or after another look, so
 * they are held apart, by a little under the time between two.
 */
export const LOOKS = { cron: "*/10 * * * * *", apartMs: 9_000 };
export type Looks = typeof LOOKS;
/**
 * Accounts it asks for at once. No more than a PDS takes from one caller, were they all there: some eight requests a
 * second, of its ten.
 */
export const LOOK = 20;
/** How long one run may take, reading an account included. */
export const RUN_MS = 5 * 60_000;
/** Accounts one copy of the API reads at once. */
export const AT_ONCE = 2;

/** A repo that is written to while it is read is read again at once, this often. */
const READS = 3;
/** Up to this many records that wait are asked for one by one, more by listing their collections. */
const SINGLY = 25;
/** Records looked up in the index at once. */
const PAGE = 500;

/** The PDSes members are on, and which of them Tap listens to: no other's word confirms or deletes anything here. */
export type IndexedRepos = PublicRepos & { readonly covers: (pds: URL) => boolean };

/** `moved`: the account went to another PDS while it was read. `uncovered`: Tap does not listen to the one it is on. */
type Read<T> = T | RepoFailure | { readonly ok: false; readonly reason: "moved" | "uncovered" };

/** What `did` has in `collections` at its PDS. */
export const readFrom = (
  publicRepos: IndexedRepos,
  did: Did,
  collections: readonly string[],
  signal: AbortSignal,
): Promise<Read<PublicRepo>> =>
  fromOnePds(publicRepos, did, signal, (pds) => readPublicRepo(publicRepos.fetch, pds, did, collections, signal));

/** What `read` finds at the PDS of `did`, one and the same from the beginning to the end. */
async function fromOnePds<T extends { readonly ok: true } | RepoFailure>(
  publicRepos: Pick<IndexedRepos, "pdsOf" | "covers">,
  did: Did,
  signal: AbortSignal,
  read: (pds: URL) => Promise<T>,
): Promise<Read<T>> {
  let repo: T | RepoFailure = { ok: false, reason: "unavailable" };
  try {
    const pds = await publicRepos.pdsOf(did, { signal });
    if (!publicRepos.covers(pds)) return { ok: false, reason: "uncovered" };
    for (let times = 0; times < READS; times++) {
      signal.throwIfAborted();
      repo = await read(pds);
      if (repo.ok || repo.reason !== "changed") break;
    }
    // Asked last, right before anything is changed: a PDS the account has left is no witness of what is deleted.
    if (repo.ok && (await publicRepos.pdsOf(did, { signal })).href !== pds.href) return { ok: false, reason: "moved" };
  } catch {
    signal.throwIfAborted();
    return { ok: false, reason: "unavailable" };
  }
  return repo;
}

/** Runs `work`, which reads `did` from its PDS, or puts it off: false when it did. */
export type InTurn = (did: Did, signal: AbortSignal, work: () => Promise<void>) => Promise<boolean>;

/**
 * Lets one account of a server be read at a time, so that a slow one takes one of the places (AT_ONCE) and not all. What
 * comes for it meanwhile waits here without a place, and is asked for again (`ask`) as the one before ends. What a stop
 * loses is still due in Postgres. `own` are the hosts of our own PDS, where most members are: they may take every place.
 */
export function serverTurns(
  { pdsOf }: Pick<PublicRepos, "pdsOf">,
  own: readonly string[],
  ask: (did: Did) => Promise<void>,
): InTurn {
  const busy = new Set<string>();
  const waiting = new Map<string, Set<Did>>();
  async function next(host: string): Promise<void> {
    const [did] = waiting.get(host) ?? [];
    if (did === undefined) return void waiting.delete(host);
    waiting.get(host)?.delete(did);
    // It is due again later when the queue does not take it.
    // ast-grep-ignore: no-silent-catch
    await ask(did).catch(() => undefined);
  }
  return async (did, signal, work) => {
    // A PDS nobody can find is the work's to report.
    // ast-grep-ignore: no-silent-catch
    const pds = await pdsOf(did, { signal }).catch(() => undefined);
    signal.throwIfAborted();
    if (pds === undefined || own.includes(pds.hostname)) {
      await work();
      return true;
    }
    if (busy.has(pds.hostname)) {
      waiting.set(pds.hostname, (waiting.get(pds.hostname) ?? new Set()).add(did));
      return false;
    }
    busy.add(pds.hostname);
    try {
      await work();
      return true;
    } finally {
      busy.delete(pds.hostname);
      await next(pds.hostname);
    }
  };
}

type ConfirmDeps = {
  readonly log: Logger;
  readonly due: Pick<ComparisonDue, "waiting" | "unconfirmed" | "answer">;
  readonly publicRepos: IndexedRepos;
  /** Has a member's page looked at. */
  readonly doubt: (did: Did) => Promise<void>;
};

const keyOf = ({ collection, rkey }: { readonly collection: string; readonly rkey: string }) => `${collection}/${rkey}`;

/**
 * Settles the records of `did` that wait to be confirmed by what its PDS has now. `version` is what the account was due
 * for before anything was asked. "all" when each was asked about, "some" when it is to go on with the rest soon, "none"
 * when the PDS did not answer for all it was asked, or for none of those it was asked about in place of all.
 */
export async function confirmWaiting(
  { log, due, publicRepos, doubt }: ConfirmDeps,
  did: Did,
  version: string,
  limit: Limit,
): Promise<"all" | "some" | "none"> {
  const { signal } = limit;
  const waiting = await due.waiting(did, limit);
  // Most often none: Tap sent the delete again right behind.
  if (waiting.size === 0) return "all";
  const done = { settled: 0, changed: 0 };
  /** Settles `records` by the CID at each, undefined for a definite none, with the repo at `rev`. */
  async function settle(records: readonly Unconfirmed[], there: ReadonlyMap<string, string | undefined>, rev: string) {
    for (const record of records) {
      // Not answered for.
      if (!there.has(keyOf(record))) continue;
      const settled = await due.answer(did, version, record, { cid: there.get(keyOf(record)), rev }, limit);
      if (settled === "stale") continue;
      done[settled === "changed" ? "changed" : "settled"] += 1;
      const card = settled === "shown" && record.collection === CARD_COLLECTION;
      if (card || isMainPage(record.collection, record.rkey)) await doubt(did);
    }
  }
  const failed = (reason: string) => {
    log.info("index.compare_failed", { reason });
    return "none" as const;
  };

  const many = [...waiting.values()].reduce((sum, count) => sum + count, 0) > SINGLY;
  const listed = many ? await readFrom(publicRepos, did, [...waiting.keys()], signal) : undefined;
  let answered: "all" | "some" | "none" = "all";
  if (listed?.ok) {
    const cids = new Map(listed.records.map((record) => [keyOf(record), record.cid]));
    for (let after: Unconfirmed | undefined; ;) {
      const records = await due.unconfirmed(did, PAGE, limit, after);
      await settle(records, new Map(records.map((record) => [keyOf(record), cids.get(keyOf(record))])), listed.rev);
      after = records.at(-1);
      if (after === undefined || records.length < PAGE) break;
    }
  } else {
    // For many, its lists are longer than this reads, or it gives none: any of them, so that none is passed over for ever.
    const records = await due.unconfirmed(did, SINGLY, limit, many ? "any" : undefined);
    const repo = await fromOnePds(publicRepos, did, signal, (pds) =>
      readSingly(publicRepos.fetch, pds, did, records, signal),
    );
    if (!repo.ok) return failed(repo.reason);
    const there = new Map(repo.answers.map((answer) => [keyOf(answer), answer.cid]));
    await settle(records, there, repo.rev);
    if (there.size < records.length) answered = "none";
    else if (many) answered = done.settled > 0 ? "some" : "none";
  }
  if (done.changed > 0) log.warn("index.record_changed", { count: done.changed });
  return answered;
}
