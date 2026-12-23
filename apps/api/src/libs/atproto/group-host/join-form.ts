// A community's join form (sh.unset.community.joinForm/self) in its Public space, the one the tabs use (tabs.ts). Anyone
// may read that space, so unset reads it as itself. An admin's save is a putRecord as the group, with a token as-group.ts
// gets for them. A Public space made before join forms has a policy without the collection, so the save adds
// it (tab-policy.ts, com.atproto.space.updateSpace, which the host lets only roles that configure the space do) and tries
// once more.
import {
  JOIN_FORM_COLLECTION,
  JOIN_FORM_KEY,
  type JoinForm,
  readJoinForm,
} from "../../../modules/communities/join-form.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { createSpace, putRecord, updateSpace } from "../pds/space-client.ts";
import { memberClient } from "../pds/repo-client.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { ActAsGroup, GroupSession } from "./as-group.ts";
import { answerDeadline, LIST_RECORDS } from "./space-index.ts";
import { tabPolicy, widerPolicy } from "./tab-policy.ts";
import { readTab, TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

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

  const records = async (group: Did) => {
    let bearer: string;
    try {
      bearer = await options.identity.signServiceJwt({ aud: options.did, lxm: LIST_RECORDS, ttlS: AUTH_TTL_S });
    } catch {
      return { ok: false as const, failure: "failed" as const };
    }
    return readTab({ fetch: hostFetch, url: options.url, bearer, deadline: answerDeadline() }, group, "public", [
      JOIN_FORM_COLLECTION,
    ]);
  };

  return {
    async read(group: Did): Promise<MemberResult<JoinForm>> {
      const listed = await records(group);
      if (!listed.ok) return listed;
      return { ok: true, value: readJoinForm(listed.records.get(`${JOIN_FORM_COLLECTION}/${JOIN_FORM_KEY}`)?.value) };
    },

    async write(member: Did, group: Did, record: Record<string, unknown>): Promise<MemberResult<null>> {
      const space = tabSpace(group, "public");
      const [listed, first] = await Promise.all([records(group), options.asGroup(member, group, space)]);
      if (!listed.ok) return listed;
      if (!first.ok) return first;
      const put = (session: GroupSession) =>
        putRecord(
          memberClient(session, group),
          space,
          { collection: JOIN_FORM_COLLECTION, rkey: JOIN_FORM_KEY },
          record,
        );
      /** A fresh token, after the space or its policy changed, with the writes the policy now gives. */
      const again = async () => {
        const next = await options.asGroup(member, group, space);
        if (!next.ok) return next;
        await put(next.value);
        return { ok: true as const, value: null };
      };
      try {
        if (!listed.exists) {
          await createSpace(memberClient(first.value, group), {
            spaceType: TAB_SPACE_TYPE,
            skey: "public",
            policy: tabPolicy(group, "public"),
          });
          return await again();
        }
        try {
          await put(first.value);
          return { ok: true, value: null };
        } catch (error) {
          if (failureOf(error) !== "forbidden") throw error;
          const policy = await widerPolicy(memberClient(first.value, group), group, "public");
          if (policy === undefined) throw error;
          await updateSpace(memberClient(first.value, group), space, policy);
          return await again();
        }
      } catch (error) {
        return { ok: false, failure: failureOf(error) };
      }
    },
  };
}
