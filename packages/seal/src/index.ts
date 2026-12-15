// Seal (packages/seal): envelope encryption, bound to column and row, for secrets the app stores and reads back.
export { type SealContext, sealContext } from "./context.ts";
export { type SealCode, SealError } from "./error.ts";
export { Keyring, keyringFile, parseKeyring, sealFields } from "./keyring.ts";
export { createSealer, type Sealer } from "./sealer.ts";
export { createJweSealer, type JweSealer, jweKid, jweUnder } from "./jwe.ts";
export { boxPrivateKey, boxPublicKey, MAX_BOX_PLAINTEXT, openSealed, sealTo } from "./box.ts";
export {
  REWRAP_BATCH,
  resealColumn,
  rewrapColumn,
  type RewrapCounts,
  type RewrapStore,
  type SealedRow,
  sealedUnder,
} from "./rewrap-column.ts";
