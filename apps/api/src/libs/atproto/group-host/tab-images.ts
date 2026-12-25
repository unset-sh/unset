// A picture on a community tab, for the image route: the group's sh.unset.embed.image record in the tab's space, read
// from the host's space index (org.atgrp.internal.listSpaceRecords, by its URI), then the file it names through
// org.atgrp.internal.getSpaceBlob, which the host serves only to a caller the space's policy lets read. Each tab is
// tried widest first: Public is publicRead, so unset reads it as itself; the others are read with service auth the
// viewer's PDS signs, so the host alone decides who reads a tab. A tab can hold pictures no card shows, or only one
// kept for fewer people: the picture is given with a card shown on any tab the viewer reads (tabs.ts `cardsShown`),
// or to someone whose roles write cards on the tab it is on as the group, for the editor and its picture chooser. Only the very
// WebP the record names is answered, without its metadata, as public-image.ts does.
import { ScopePermissions } from "@atproto/oauth-scopes";
import { blobCid } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { TAB_NAMES } from "../../../modules/communities/tabs.ts";
import { CARD_COLLECTION, showsImage } from "../../../shared/documents/public-page.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { isRecordFile, parseImageRecord } from "../../../shared/records/image.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import type { CommunityTab, MemberResult } from "../../../modules/communities/contracts.ts";
import type { CommunityImagesPort, LibraryImagesPort } from "../../../modules/image/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { memberServiceAuth } from "./membership.ts";
import type { ScopedAsGroup } from "./as-group.ts";
import type { HostedGroups } from "./hosted.ts";
import { answerDeadline, LIST_RECORDS } from "./space-index.ts";
import { cardsShown, GET_SPACE_BLOB, readTab, TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

const CALL_TIMEOUT_MS = 10_000;
const AUTH_TTL_S = 60;

type Read = Awaited<ReturnType<LibraryImagesPort["read"]>>;
type FileRead = Awaited<ReturnType<CommunityImagesPort>>;

export type TabImagesOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  /** Whether a DID is a group of this host, by its own document. */
  readonly hosted: HostedGroups;
  readonly pdsCall: PdsCall;
  /** The host's token to write a tab as the group, whose scope says what the asker may write there (as-group.ts). */
  readonly asGroup: ScopedAsGroup;
  /** The egress guard's libraryFetch, for the record. */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, capped at the lexicon's largest file. */
  readonly fileFetch: Fetch;
};

/**
 * The file of `group`'s image record `rkey` at version `cid`, from Public or a tab the host lets `viewer` read, when a
 * card on any of those shows it or `viewer` edits the tab it is on, and `screen` lets it through.
 */
export type TabImages = CommunityImagesPort;

export function createTabImages(options: TabImagesOptions): TabImages {
  const hostFetch = boundAtprotoFetch(options.fetch);

  type Bearer = (lxm: string) => Promise<MemberResult<string>>;
  const asUnset: Bearer = async (lxm) => {
    try {
      return { ok: true, value: await options.identity.signServiceJwt({ aud: options.did, lxm, ttlS: AUTH_TTL_S }) };
    } catch {
      return { ok: false, failure: "failed" };
    }
  };

  const call = (send: Fetch, lxm: string, query: Record<string, string>, token: string) =>
    send(new URL(`/xrpc/${lxm}?${new URLSearchParams(query).toString()}`, options.url), {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });

  type ImageRecord = Extract<ReturnType<typeof parseImageRecord>, { readonly ok: true }>["record"];
  type Kept = { readonly space: string; readonly bearer: Bearer; readonly record: ImageRecord };

  /**
   * What one tab says of the picture: its record there (`kept`), and whether a card its readers are shown names it.
   * `absent` when the host does not let this caller read the tab.
   */
  const lookIn = async (
    group: Did,
    tab: CommunityTab["tab"],
    rkey: string,
    cid: string,
    bearer: Bearer,
  ): Promise<{ readonly kept: Kept | undefined; readonly shown: boolean } | Unread | "absent"> => {
    const space = tabSpace(group, tab);
    const uri = `${space}/${group}/${IMAGE_COLLECTION}/${rkey}`;
    const listAuth = await bearer(LIST_RECORDS);
    if (!listAuth.ok) return refused(listAuth.failure);
    // Side by side, and a tab that cannot be read is said whether or not it has the picture: only then does the answer
    // not tell that one no card shows is there.
    const [listed, held] = await Promise.all([
      call(hostFetch, LIST_RECORDS, { group, space, uri }, listAuth.value),
      readTab({ fetch: hostFetch, url: options.url, bearer: listAuth.value, deadline: answerDeadline() }, group, tab),
    ]);
    if (listed.status >= 500) return { ok: false, reason: "unavailable" };
    if (!held.ok) return refused(held.failure);
    if (!listed.ok) return "absent";
    const { records } = (await listed.json().catch(() => ({}))) as { records?: unknown };
    const record = (Array.isArray(records) ? records : []).find((entry: unknown) => {
      const found = (entry ?? {}) as Record<string, unknown>;
      return found.uri === uri && found.repo === group && found.cid === cid;
    }) as { value?: unknown } | undefined;
    const parsed = record === undefined ? undefined : parseImageRecord(record.value);
    const cards = await cardsShown(group, held.records);
    return {
      kept: parsed?.ok === true ? { space, bearer, record: parsed.record } : undefined,
      shown: cards !== undefined && showsImage(cards, group, rkey, cid),
    };
  };

  const fileOf = async (group: Did, { space, bearer, record }: Kept): Promise<FileRead> => {
    const blobAuth = await bearer(GET_SPACE_BLOB);
    // Told apart only here, for a picture the viewer may have; without the scope to list a tab, nothing is said of one.
    if (!blobAuth.ok && blobAuth.failure === "scope_missing") return { ok: false, reason: "scope_missing" };
    if (!blobAuth.ok) return whyUnread(refused(blobAuth.failure));
    // Not swallowed: a host that gives no answer is told to the caller as `unavailable`.
    // ast-grep-ignore: no-silent-catch
    const file = await call(
      options.fileFetch,
      GET_SPACE_BLOB,
      { group, space, repo: group, cid: blobCid(record.image) },
      blobAuth.value,
    ).catch(() => undefined);
    if (file === undefined) return { ok: false, reason: "unavailable" };
    if (file.status >= 500) return { ok: false, reason: "unavailable" };
    if (!file.ok) return { ok: false, reason: "not_found" };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const stripped = (await isRecordFile(record, bytes)) ? stripMetadata(bytes) : undefined;
    return stripped?.ok
      ? { ok: true, bytes: stripped.bytes, pixels: record.aspectRatio }
      : { ok: false, reason: "failed" };
  };

  type May = { readonly kept: Kept; readonly tabs: readonly CommunityTab["tab"][] };

  return async (group, rkey, cid, viewer, screen) => {
    // One token for each method serves the whole request: the host decides anew on every call made with it.
    const tokens = new Map<string, ReturnType<Bearer>>();
    const asViewer: Bearer = (lxm) => {
      if (viewer === undefined) return Promise.resolve({ ok: false, failure: "forbidden" });
      const token = tokens.get(lxm) ?? memberServiceAuth(options.pdsCall, options.did, viewer, lxm);
      tokens.set(lxm, token);
      return token;
    };

    /**
     * Whether the asker may have the picture now, and from which of `tabs` that shows. A card on one tab may show a
     * picture kept on another, so each is looked in until both are found.
     */
    const mayHave = async (tabs: readonly CommunityTab["tab"][]): Promise<May | Unread> => {
      let kept: { readonly at: Kept; readonly tab: CommunityTab["tab"] } | undefined;
      let shownOn: CommunityTab["tab"] | undefined;
      for (const tab of tabs) {
        const found = await lookIn(group, tab, rkey, cid, tab === "public" ? asUnset : asViewer);
        if (found === "absent") continue;
        if ("ok" in found) return found;
        if (found.kept !== undefined) kept ??= { at: found.kept, tab };
        if (found.shown) shownOn ??= tab;
        if (kept !== undefined && shownOn !== undefined)
          return { kept: kept.at, tabs: kept.tab === shownOn ? [shownOn] : [kept.tab, shownOn] };
      }
      // Asked also when the picture is not there, so that both answers of "not found" take the same work. No answer
      // reads as no: "unavailable" here would tell anyone else that the picture is there.
      const space = kept?.at.space ?? tabSpace(group, "public");
      const acting = viewer === undefined ? undefined : await options.asGroup(viewer, group, space);
      const edits = acting?.ok === true && writesCards(acting.value.scope, group, space);
      return kept !== undefined && edits ? { kept: kept.at, tabs: [kept.tab] } : { ok: false, reason: "not_found" };
    };

    try {
      const own = await options.hosted(group);
      if (!own.ok) return own;
      const may = await mayHave(viewer === undefined ? ["public"] : TAB_NAMES);
      if ("ok" in may) return may;
      const screened = async () => {
        const file = await fileOf(group, may.kept);
        return file.ok ? screen(file) : file;
      };
      const file = await screened().catch((): FileRead => ({ ok: false, reason: "unavailable" }));
      // Asked again once the file is here and screened, also when it is not: until then nothing is said of it.
      const still = await mayHave(may.tabs);
      return "ok" in still ? still : file;
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}

/** Whether a token of this scope puts cards on the tab, and so may show any picture kept there. */
export function writesCards(scope: string, group: Did, space: string): boolean {
  const permissions = new ScopePermissions(scope.split(" ").filter((token) => token !== ""));
  const tab = { spaceType: TAB_SPACE_TYPE, authority: group, skey: space.slice(space.lastIndexOf("/") + 1) };
  return (["create", "update"] as const).some((action) =>
    permissions.allowsSpace(tab as Parameters<ScopePermissions["allowsSpace"]>[0], {
      collection: CARD_COLLECTION,
      action,
    }),
  );
}

type Unread = Extract<Read, { readonly ok: false }>;
const whyUnread = (unread: Unread | "absent"): Unread =>
  unread === "absent" ? { ok: false, reason: "not_found" } : unread;

/** A viewer whose PDS would not sign for them sees no Members picture; only an unreachable one is a passing failure. */
function refused(failure: Extract<MemberResult<never>, { ok: false }>["failure"]): Unread | "absent" {
  if (failure === "host_unreachable") return { ok: false, reason: "unavailable" };
  return failure === "failed" ? { ok: false, reason: "failed" } : "absent";
}
