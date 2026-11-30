// The `actor` route parameter of /@<actor>: a handle or a DID, in the shape the AT Protocol allows. A path that is
// neither is a framework 404 before any backend call, so a typo or a probe never reaches identity resolution.

/** The handle syntax (https://atproto.com/specs/handle), either case: the route redirects to the lowercase form. */
const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i;
/** did:plc is 24 base32 characters (https://atproto.com/specs/did); did:web is a hostname, possibly with a port. */
const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
const DID_WEB = /^did:web:[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i;
const MAX = 253;

/** The param when it is a handle or a DID, else undefined (kit 3.2.0 `defineParams`: undefined means no match). */
export const actor = (param: string): string | undefined =>
  param.length <= MAX && (HANDLE.test(param) || DID_PLC.test(param) || DID_WEB.test(param)) ? param : undefined;
