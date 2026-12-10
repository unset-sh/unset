// Reports filed with our Ozone in unset's own name: a signed-out visitor's report, or one of unset's automatic checks.
// The call carries atproto service auth signed by unset's did:web (adapters/atproto/service-identity.ts), so Ozone
// records unset as the reporter; a member's own report goes through their PDS instead (adapters/atproto/pds/report.ts).
import type { ServiceIdentity } from "../atproto/service-identity.ts";
import type { Fetch } from "../egress/index.ts";
import { fitComment, type ServiceReportPort } from "../../domains/moderation/report.ts";

const CREATE_REPORT = "com.atproto.moderation.createReport";
const AUTH_TTL_S = 60;

/** `ServiceReportPort` against Ozone at `origin`, whose service DID is `moderationDid`. */
export function createServiceReports(options: {
  readonly origin: string;
  readonly moderationDid: string;
  readonly identity: ServiceIdentity;
  readonly fetch: Fetch;
}): NonNullable<ServiceReportPort> {
  return async ({ subject, reasonType, comment, automated }) => {
    const body = {
      reasonType,
      subject:
        subject.kind === "account"
          ? { $type: "com.atproto.admin.defs#repoRef", did: subject.did }
          : {
              $type: "com.atproto.repo.strongRef",
              uri: subject.uri,
              cid: subject.cid,
            },
      ...(comment === undefined || comment === "" ? {} : { reason: fitComment(comment) }),
      modTool: {
        name: "unset",
        ...(automated ? { meta: { isAutomated: true } } : {}),
      },
    };
    try {
      const token = await options.identity.signServiceJwt({
        aud: options.moderationDid,
        lxm: CREATE_REPORT,
        ttlS: AUTH_TTL_S,
      });
      const response = await options.fetch(new URL(`/xrpc/${CREATE_REPORT}`, options.origin).href, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      await response.body?.cancel();
      if (response.ok) return "filed";
      return response.status >= 500 ? "unavailable" : "refused";
    } catch {
      return "unavailable";
    }
  };
}
