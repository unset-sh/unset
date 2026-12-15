# How the chat page handles keys

Design notes for the code in `src/matrix/` (client, recovery, verification, attachments) and `src/domain/passkey-unlock.ts`.
The page runs matrix-js-sdk's Rust crypto in the browser, following Element's order of calls.

## Client start

`src/matrix/client.ts` creates the client on the session the door handed over, calls `initRustCrypto` with the lock key
as `storageKey` and the store prefix `unset-chat:<chat id>`, sets `OnlySignedDevicesIsolationMode`, then starts the client
with lazy member loading and the default in-memory sync store. The import is `matrix-js-sdk/lib/matrix.js`, not the
browser entry, which would also open a legacy crypto store for every account.

With `OnlySignedDevicesIsolationMode`, room keys go only to devices their owner cross-signed, and only messages from such
devices decrypt. A browser that has not entered the recovery key is not cross-signed, so it receives no keys and the page
shows it locked with no messages. A device our servers mint is treated the same way. There is no offline (dehydrated)
device because the server has MSC3814 off.

Every room key is backed up as soon as it is made or received, rather than after the SDK's random wait of up to 10 s, so a
browser closed inside that window has not lost what it sent or read.

## Recovery key, vault and backup

The SDK makes the recovery key, the signing keys, the secret-storage vault and the key backup. `recovery.ts` decides when to
call it and holds the key in memory only while a call needs it (`during`); outside it the SDK is answered null.

- Setup first shows a key made in the page. Nothing reaches the server until the member says it is saved (`storeKey`), so a
  setup left half-way leaves no identity behind. For an account with no identity the signing keys are made first, since the
  vault stores them; then a new vault under the key and a new backup. Setup counts as done only when both are confirmed.
- Old backup versions always stay (`keepingBackups`). Only apps/api deletes them, on the member's passkey, and the edge
  refuses a `DELETE` under `/room_keys/` (deploy/services/synapse/README.md).
- `keepingBackups` wraps the client's request function so the SDK sees no current backup during a new setup. Without it,
  `setupKeyBackup` deletes every version `GET /room_keys/version` names. `withoutVault` hides the vault while a new
  identity is made, because `resetCrossSigning` exports the private keys before it uploads. Both are tied to the pinned
  SDK and are rechecked whenever matrix-js-sdk moves.
- "Is the vault complete" is read from the server, not the SDK: the SDK answers from the first sync, which Synapse may
  serve from a 2-minute cache taken before the vault was written, and a reload in that window would offer a new key over
  the saved one.
- A browser's phase is `setup`, `interrupted`, `ready` or `locked`. `interrupted` is an identity with no complete vault and
  none of its keys in this browser; when the server holds no vault key and no backup it is `restartable`, and a fresh
  unset.sh step-up (`org.unset.reset`) may replace the identity.
- "Lost your passkey and recovery key?" replaces the identity through user-interactive auth with the erase-key ticket
  (`org.unset.force_reset`), then archives the old vault and clears its default key. The identity goes first, so a refused
  ticket leaves the vault as it was.

## Archived vaults and old keys

Every vault a new key replaced is appended to an archive list (account data, appended by the door, emptied only by
apps/api `deleteHistory`) with the backup version its key opens. `unlockArchived` opens an archived vault with an old
recovery key and imports every room key of that backup version with `importRoomKeys`, not `importBackedUpRoomKeys`, so the
SDK does not mark them as backed up and uploads them to the current backup. A later browser then reads them with today's
key alone. Before a new key replaces an unlocked browser's vault, the current backup is restored into the local store so
the new backup holds the whole history.

## Copy of the keys in the member's space

`spaceCopy` writes the room keys (`exportRoomKeysAsJson`) under the backup key, plus the vault's own copy of that backup key
and its description, all in `m.secret_storage.v1.aes-hmac-sha2` format. The file and the recovery key alone read the
history even if the chat server lost the vault and the backup. The record is limited by a stock PDS's blob upload limit, so
a history past 5 MiB of keys is not copied.

## Passkey unlock

A chat passkey's PRF output (WebAuthn L3 `prf` extension) is run through HKDF-SHA-256, and the result wraps the recovery key
with AES-256-GCM, bound to the credential id and the chat user id. The door keeps only the wrapped key; the PRF output never
leaves the page, so only the passkey can unwrap it. The passkey assertion at sign-in is also the door's gate
(apps/chat-door `domain/passkey.ts`), so one prompt does both. The typed recovery key stays the fallback. The member's
unset.sh passkey can serve the same way, asked on unset.sh's rpId through Related Origin Requests.

After a reset, a passkey the member had before still opens the old recovery key it wrapped: "Use an older passkey" on
the older-messages screen asks for one of the door's retired passkeys (their unset.sh one first), unwraps each old key
the door gives back for it, and runs each through `unlockArchived`, as a typed old key would.

## Verification

`verification.ts` uses SAS (`m.sas.v1`, emoji and decimal). QR is not offered: showing a code needs an encoder, scanning
needs a decoder, the page ships neither, and the box's frame on unset.sh has no camera permission.

The SDK sends in-room verification events in the clear, which the server refuses because every message here is Megolm.
`encryptVerification` sends each one through the client's own `sendEvent` instead, which encrypts it for the room.

## Attachments

Files are encrypted in the browser (AES-256-CTR, fresh key and IV per file, SHA-256 of the ciphertext) with
matrix-sdk-crypto-wasm's `Attachment.encrypt`, uploaded as ciphertext, and sent as an `m.image` or `m.file` whose `file`
block carries the key. `Attachment.decrypt` checks the hash and refuses a mismatch. A message whose file is not encrypted
(a bare `url`) is never shown. Pictures are stripped of metadata by packages/picture-metadata before sending; containers
that can carry a location and are not stripped are refused rather than sent.
