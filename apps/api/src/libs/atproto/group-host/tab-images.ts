// A picture on a community tab, for the image route: the group's sh.unset.embed.image record in the tab's space, read
// from the host's space index (org.atgrp.internal.listSpaceRecords, by its URI), then the file it names through
// org.atgrp.internal.getSpaceBlob, which the host serves only to a caller the space's policy lets read. Each tab is
// tried widest first: Public is publicRead, so unset reads it as itself; the others are read with service auth the
// viewer's PDS signs, so the host alone decides who reads a tab. A tab can hold pictures no card shows, or only one
// kept for fewer people: the picture is given with a card shown on any tab the viewer reads (tabs.ts `cardsShown`),
// or to someone whose roles write the tab it is on as the group, for the editor and its picture chooser. Only the very
// WebP the record names is answered, without its metadata, as public-image.ts does.
import { blobCid } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { TAB_NAMES } from "../../../modules/communities/tabs.ts";
import { showsImage } from "../../../shared/documents/public-page.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { isRecordFile, parseImageRecord } from "../../../shared/records/image.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import type { CommunityTab, MemberResult } from "../../../modules/communities/contracts.ts";
import type { LibraryImagesPort } from "../../../modules/image/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { memberServiceAuth } from "./membership.ts";
import type { ActAsGroup } from "./as-group.ts";
import { cardsShown, GET_SPACE_BLOB, LIST_RECORDS, readTab, tabSpace } from "./tabs.ts";

const CALL_TIMEOUT_MS = 10_000;
const AUTH_TTL_S = 60;

type Read = Awaited<ReturnType<LibraryImagesPort["read"]>>;

export type TabImagesOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  readonly pdsCall: PdsCall;
  /** The host's token to write a tab as the group, which it gives only to those who may (as-group.ts). */
  readonly asGroup: ActAsGroup;
  /** The egress guard's libraryFetch, for the record. */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, capped at the lexicon's largest file. */
  readonly fileFetch: Fetch;
};

/**
 * The file of `group`'s image record `rkey` at version `cid`, from Public or a tab the host lets `viewer` read, when a
 * card on any of those shows it or `viewer` edits the tab it is on.
 */
export type TabImages = (group: Did, rkey: string, cid: string, viewer: Did | undefined) => Promise<Read>;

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
      readTab(hostFetch, options.url, group, tab, listAuth.value),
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

  const fileOf = async (group: Did, { space, bearer, record }: Kept): Promise<Read> => {
    const blobAuth = await bearer(GET_SPACE_BLOB);
    if (!blobAuth.ok) return whyUnread(refused(blobAuth.failure));
    const file = await call(
      options.fileFetch,
      GET_SPACE_BLOB,
      { group, space, repo: group, cid: blobCid(record.image) },
      blobAuth.value,
    );
    if (file.status >= 500) return { ok: false, reason: "unavailable" };
    if (!file.ok) return { ok: false, reason: "not_found" };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const stripped = (await isRecordFile(record, bytes)) ? stripMetadata(bytes) : undefined;
    return stripped?.ok
      ? { ok: true, bytes: stripped.bytes, pixels: record.aspectRatio }
      : { ok: false, reason: "failed" };
  };

  return async (group, rkey, cid, viewer) => {
    try {
      const asViewer: Bearer = (lxm) =>
        viewer === undefined
          ? Promise.resolve({ ok: false, failure: "forbidden" })
          : memberServiceAuth(options.pdsCall, options.did, viewer, lxm);
      // A card on one tab may show a picture kept on another, so every tab the viewer reads is looked in until both the
      // picture and a card that shows it are found.
      let kept: Kept | undefined;
      let shown = false;
      for (const tab of viewer === undefined ? (["public"] as const) : TAB_NAMES) {
        const found = await lookIn(group, tab, rkey, cid, tab === "public" ? asUnset : asViewer);
        if (found === "absent") continue;
        if ("ok" in found) return found;
        kept ??= found.kept;
        shown ||= found.shown;
        if (kept !== undefined && shown) return await fileOf(group, kept);
      }
      // No answer reads as no: "unavailable" here would tell anyone else that the picture is there.
      const edits = kept !== undefined && viewer !== undefined && (await options.asGroup(viewer, group, kept.space)).ok;
      return kept !== undefined && edits ? await fileOf(group, kept) : { ok: false, reason: "not_found" };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}

type Unread = Extract<Read, { readonly ok: false }>;
const whyUnread = (unread: Unread | "absent"): Unread =>
  unread === "absent" ? { ok: false, reason: "not_found" } : unread;

/** A viewer whose PDS would not sign for them sees no Members picture; only an unreachable one is a passing failure. */
function refused(failure: Extract<MemberResult<never>, { ok: false }>["failure"]): Unread | "absent" {
  if (failure === "host_unreachable") return { ok: false, reason: "unavailable" };
  return failure === "failed" ? { ok: false, reason: "failed" } : "absent";
}
