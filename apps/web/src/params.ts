// Route parameter matchers, as kit 3.2.0 reads them (a route says `[actor=actor]`); undefined means no match, a 404.
import { isLegalDocument } from "#lib/legal/names.ts";
import { defineParams } from "@sveltejs/kit/params";

/** The handle syntax (https://atproto.com/specs/handle), either case: the route redirects to the lowercase form. */
const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i;
/** did:plc is 24 base32 characters (https://atproto.com/specs/did); did:web is a hostname, possibly with a port. */
const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
const DID_WEB = /^did:web:[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i;
const MAX = 253;

export const params = defineParams({
  actor: (param) =>
    param.length <= MAX && (HANDLE.test(param) || DID_PLC.test(param) || DID_WEB.test(param)) ? param : undefined,
  legal: (param) => (isLegalDocument(param) ? param : undefined),
});
