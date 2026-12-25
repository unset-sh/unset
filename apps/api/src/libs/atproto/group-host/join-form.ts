// A community's join form (sh.unset.community.joinForm/self) in its Public space, the one the tabs use (tabs.ts). Anyone
// may read that space, so unset reads it as itself: that one record, by its URI. An admin's save is a putRecord as the
// group, with a token as-group.ts gets for them. One the space's policy refuses is refused, and the policy stays as it is
// (tab-policy.ts).
import {
  JOIN_FORM_COLLECTION,
  JOIN_FORM_KEY,
  type JoinForm,
  readJoinForm,
} from "../../../modules/communities/join-form.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { createSpace, putRecord } from "../pds/space-client.ts";
import { memberClient } from "../pds/repo-client.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { ActAsGroup, GroupSession } from "./as-group.ts";
import { answerDeadline, LIST_RECORDS, readIndex } from "./space-index.ts";
import { tabPolicy } from "./tab-policy.ts";
import { TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

const AUTH_TTL_S = 60;

export type JoinFormsOptions = {
  readonly url: URL;
  /** The host's service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  readonly asGroup: ActAsGroup;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

const statusOf = (error: unknown): number => {
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : 502;
};

const failureOf = (error: unknown): MemberFailure => {
  const status = statusOf(error);
  if (status >= 500) return "host_unreachable";
  return status === 401 || status === 403 ? "forbidden" : "failed";
};

export function createJoinForms(options: JoinFormsOptions) {
  const hostFetch = boundAtprotoFetch(options.fetch);

  /** The form as stored, undefined for none; `exists` is false when the Public space was never made. */
  const stored = async (group: Did) => {
    let bearer: string;
    try {
      bearer = await options.identity.signServiceJwt({ aud: options.did, lxm: LIST_RECORDS, ttlS: AUTH_TTL_S });
    } catch {
      return { ok: false as const, failure: "failed" as const };
    }
    const space = tabSpace(group, "public");
    const uri = `${space}/${group}/${JOIN_FORM_COLLECTION}/${JOIN_FORM_KEY}`;
    let value: unknown;
    const index = { fetch: hostFetch, url: options.url, bearer, deadline: answerDeadline() };
    const failure = await readIndex(index, { group, space, uri }, (records) => {
      value ??= records.find((record) => record.repo === group && record.uri === uri)?.value;
    });
    if (failure !== undefined && failure !== "no_space") return { ok: false as const, failure };
    return { ok: true as const, exists: failure === undefined, value };
  };

  return {
    async read(group: Did): Promise<MemberResult<JoinForm>> {
      const form = await stored(group);
      return form.ok ? { ok: true, value: readJoinForm(form.value) } : form;
    },

    async write(member: Did, group: Did, record: Record<string, unknown>): Promise<MemberResult<null>> {
      const space = tabSpace(group, "public");
      const [before, first] = await Promise.all([stored(group), options.asGroup(member, group, space)]);
      if (!before.ok) return before;
      if (!first.ok) return first;
      let session: GroupSession = first.value;
      try {
        if (!before.exists) {
          await createSpace(memberClient(session, group), {
            spaceType: TAB_SPACE_TYPE,
            skey: "public",
            policy: tabPolicy(group, "public"),
          });
          // The token that made the space holds no writes in it; the next one holds the policy's.
          const next = await options.asGroup(member, group, space);
          if (!next.ok) return next;
          session = next.value;
        }
        const at = { collection: JOIN_FORM_COLLECTION, rkey: JOIN_FORM_KEY };
        await putRecord(memberClient(session, group), space, at, record);
        return { ok: true, value: null };
      } catch (error) {
        return { ok: false, failure: failureOf(error) };
      }
    },
  };
}
