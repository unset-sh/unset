// One open report per reporter and subject: a report of an account or record the reporter already reported within `windowMs`
// is answered as sent and not forwarded again, so the moderators' queue holds it once. The claim is released when
// forwarding fails, so a failed report can be sent again. Its key is an HMAC, since who reported whom must be readable
// nowhere but at the moderators, and a bare hash of two public DIDs is found by trying them.
import { createHmac, hkdfSync } from "node:crypto";
import type { ReportPort } from "../../modules/reports/contracts.ts";
import { type Logger, warnOf } from "../../shared/log/index.ts";
import type { ValkeyClient } from "./client.ts";

export function reportOnce(
  client: ValkeyClient,
  report: NonNullable<ReportPort>,
  windowMs: number,
  /** The auth secret this key is derived from; after a rotation the open reports are forgotten. */
  secret: string,
  log: Pick<Logger, "warn">,
): NonNullable<ReportPort> {
  const hmacKey = Buffer.from(hkdfSync("sha256", secret, "", "unset:report-once:v1", 32));
  return async (did, subject, reason, comment) => {
    const about = subject.kind === "account" ? subject.did : subject.uri;
    const key = `report:${createHmac("sha256", hmacKey).update(`${did}\0${about}`).digest("hex")}`;
    // This attempt's own value, so what it releases is never another attempt's claim: its answer may have been lost, or
    // its claim may have expired while the report was under way.
    const mine = crypto.randomUUID();
    // A claim left behind answers the member's next try as sent until its window ends, so that leaves a line.
    const release = () => client.send("DELIFEQ", [key, mine]).catch(warnOf(log, "report.claim_kept"));
    // A cache outage must not stop a report: without the claim it is forwarded, possibly twice.
    const claimed: unknown = await client
      .send("SET", [key, mine, "NX", "PX", String(windowMs)])
      .catch(() => "unclaimed");
    if (claimed === null) return { ok: true };
    try {
      const sent = await report(did, subject, reason, comment);
      if (!sent.ok) await release();
      return sent;
    } catch (error) {
      await release();
      throw error;
    }
  };
}
