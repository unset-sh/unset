// The egress guard: the single egress classifier. Every caller-influenced outbound connection
// resolves and vets its host here and connects only to a vetted address (dependency-cruiser keeps raw network access
// inside this folder).
export { classifyAddress, isPublicHost } from "./address-policy.ts";
export { copiesOf, resolveTxt, type TxtOptions, type TxtResolver } from "./dns.ts";
export { type Fetch, type FetchDefaults, guardedFetch, libraryFetch } from "./library-fetch.ts";
export {
  agentClientMetadata,
  atproto,
  atprotoBlobUpload,
  DEFAULT_REQUEST_BYTES,
  internalPolicy,
  LOCAL_PLC_ORIGIN,
  linkPage,
  localPlc,
  networkHistory,
  PICTURE_READ_BYTES,
  pictureSource,
  type Policy,
  plc,
  REQUEST_BODY_CEILING,
} from "./policies.ts";
export {
  createNetGuard,
  type EgressEvent,
  type GuardedRequest,
  type GuardedResponse,
  mediaType,
  type NetGuard,
  type NetGuardSettings,
} from "./request.ts";
export {
  isUnreachable,
  type LookupAnswer,
  type NetGuardCode,
  NetGuardError,
  type ResolveOptions,
  resolveVetted,
} from "./resolve.ts";
