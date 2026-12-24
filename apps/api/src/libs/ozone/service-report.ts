// Reports filed with our Ozone in unset's own name: a signed-out visitor's report, or one of unset's automatic checks.
// The call carries atproto service auth signed by unset's did:web (libs/atproto/service-identity.ts), so Ozone
// records unset as the reporter; a member's own report goes through their PDS instead (libs/atproto/pds/report.ts).
import type { ServiceIdentity } from "../atproto/service-identity.ts";
import type { Fetch } from "../egress/index.ts";
import { fitComment, type ServiceReportPort, subjectRef } from "../../shared/reports/report.ts";

const CREATE_REPORT = "com.atproto.moderation.createReport";
const AUTH_TTL_S = 60;
/** Ozone will not take this report. A 401 refuses unset itself and a 429 is about the moment: neither is about it. */
const REFUSED = new Set([400, 403, 413]);

/** `ServiceReportPort` against Ozone at `origin`, whose service DID is `moderationDid`. */
export function createServiceReports(options: {
  readonly origin: string;
  readonly moderationDid: string;
  readonly identity: ServiceIdentity;
  readonly fetch: Fetch;
}): NonNullable<ServiceReportPort> {
  return async ({ subject, reasonType, comment, automated, again = false }) => {
    const body = {
      reasonType,
      subject: subjectRef(subject),
      ...(comment === undefined || comment === "" ? {} : { reason: fitComment(comment) }),
      modTool: {
        name: "unset",
        ...(automated ? { meta: { isAutomated: true, ...(again ? { sentAgain: true } : {}) } } : {}),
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
      return REFUSED.has(response.status) ? "refused" : "unavailable";
    } catch {
      return "unavailable";
    }
  };
}
