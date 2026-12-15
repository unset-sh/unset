import type { UploadOrigin } from "./accounts/index.ts";
import type { ClientIp } from "./http/client-ip.ts";

export function uploadOrigin(request: Request, ip: ClientIp | null): UploadOrigin {
  const userAgent = request.headers.get("user-agent");
  return {
    ...(ip === null ? {} : { address: ip.evidenceAddress() }),
    ...(userAgent === null ? {} : { userAgent }),
  };
}
