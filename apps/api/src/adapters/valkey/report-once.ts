// One open report per reporter and subject: a report of an account or record the reporter already reported within `windowMs`
// is answered as sent and not forwarded again, so the moderators' queue holds it once. The claim is released when
// forwarding fails, so a failed report can be sent again.
import type { ReportPort } from "../../modules/reports/contracts.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

export function reportOnce(
  options: ValkeyOptions,
  report: NonNullable<ReportPort>,
  windowMs: number,
): NonNullable<ReportPort> {
  const client = clientOf(options);
  return async (did, subject, reason, comment) => {
    const key = `report:${did}:${subject.kind === "account" ? subject.did : subject.uri}`;
    // A cache outage must not stop a report: without the claim it is forwarded, possibly twice.
    const claimed: unknown = await client
      .send("SET", [key, "1", "NX", "PX", String(windowMs)])
      .catch(() => "unclaimed");
    if (claimed === null) return { ok: true };
    try {
      const sent = await report(did, subject, reason, comment);
      if (!sent.ok) await client.send("DEL", [key]);
      return sent;
    } catch (error) {
      // The report's own error is passed on; a claim left behind expires with its window.
      // ast-grep-ignore: no-silent-catch
      await client.send("DEL", [key]).catch(() => undefined);
      throw error;
    }
  };
}
