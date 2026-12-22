// The official client (@atproto/lex-client 0.7.5) for public repos: records, commits and files, each call typed by its
// lexicon (@unset-sh/lexicons/atproto). The client reads a whole answer with no bound of its own (lex-rpc 0.3.5
// response.js), so every fetch it is given here counts the answer first. It sends each request once: retries are
// pds-call.ts's.
import { Client } from "@atproto/lex-client";
import type { Did } from "../../../domains/identity/index.ts";
import type { Fetch } from "../../egress/library-fetch.ts";

/** A DID as the generated types write one. */
export type DidString = NonNullable<Client["did"]>;

/**
 * A record is anybody's data. One broken link, file or date in it must not lose the whole answer: the owning domain
 * reads it field by field (domains/profile/lenient-record.ts).
 */
const READING = { strictResponseProcessing: false } as const;

/** With no session, at `service`. `fetch` is the egress guard's, bounded. */
export const publicClient = (fetch: Fetch, service: URL): Client =>
  new Client({ service, fetch: Object.assign(fetch, { preconnect: () => undefined }) }, READING);

/** What sends a request as the member: an OAuth session, or an Agent over one. */
type MemberSession = { fetchHandler(path: `/${string}`, init: RequestInit): Promise<Response> };

/**
 * As the member, on the session `pdsCall` gives an operation: its requests, signals and deadline stay that session's
 * (pds-call.ts).
 */
export const memberClient = (session: MemberSession, did: Did): Client =>
  new Client(
    { did: did as string as DidString, fetchHandler: (path, init) => session.fetchHandler(path, init) },
    READING,
  );
