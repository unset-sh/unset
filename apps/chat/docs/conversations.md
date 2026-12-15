# How conversations map onto Matrix

`src/matrix/conversations.ts` turns the SDK's rooms and events into the conversations of `src/domain/conversations.ts`.
Nothing SDK-shaped leaves the matrix adapter.

- **Direct rooms.** The account's `m.direct` map, and for a room not in it the `is_direct` invite
  (`Room.getDMInviter`). `find` takes a joined, available room from `m.direct` with exactly this person.
- **Start.** `createRoom` with exactly `{preset: trusted_private_chat, is_direct: true, invite: [them]}` and no
  `initial_state`, the only shape the Synapse policy takes (it adds Megolm itself). Then `m.direct`, then the intro, if
  any, once sync shows the room encrypted. The policy takes that one message and refuses every other until both people
  have joined, so a request shows "waiting" to its sender. The SDK shares its key with the invitee
  (`Room.shouldEncryptForInvitedMembers`).
- **Intro.** An invitee reads no room event before joining, so the intro comes from the policy module's
  `GET /_synapse/client/unset/intro` (deploy/services/synapse/README.md), is decrypted like any event, and shows only when
  it is encrypted text from the inviter. `OnlySignedDevicesIsolationMode` decrypts only from a device the SDK knows to be
  cross-signed, and the SDK tracks devices of joined rooms' members only, so the invite room's `m.room.encryption` is
  handed to the sync loop's `onCryptoEvent` first and `onSyncCompleted` then sends the queued key query. The intro is
  looked for a few times while it is missing or not yet decrypted, since the inviter sends it a moment after the invite and
  its keys arrive after the first try.
- **Accept and decline.** `joinRoom` then `m.direct`; decline leaves.
- **Watch.** Re-read on the client's room and event changes; the newest message from the other person is marked read with
  a public `m.read` receipt while the page is seen. A view with no message to show while older ones exist pages back on
  its own, as after a new browser's first sync, whose newest events can all be verification events.
- **Files.** Encrypted in the browser (`attachments.ts`) and uploaded as ciphertext with `client.uploadContent`, no file
  name sent, then an `m.image` or `m.file` whose `file` block carries the key. Until the upload ends it is listed as this
  member's message with its progress; a failed one is retried from its bytes, which stay in page memory until then.
  `openFile` downloads through authenticated media (MSC3916) and decrypts.
- **Messages.** Decrypted in place by the SDK; a failure is "unreadable". Only encrypted events are listed, since the
  homeserver is not trusted and a plaintext message it serves is left out. This member's own local echo
  (`event.status` set) is listed before it is encrypted: `NOT_SENT` is "failed" and `resendEvent` retries it; `SENT` and a
  remote echo are "sent".
- **A changed key.** `getUserVerificationStatus(other).needsUserApproval` is set by matrix-sdk-crypto when the other
  person's master key differs from the one it pinned on first sight, unless the new one is verified. The composer is then
  `key_changed` until the member's press pins it (`pinCurrentUserIdentity`). The SDK's isolation mode shares keys by
  identity and refuses only for a verified user whose identity changed, so an unverified user's send would reach the new
  identity's devices without this hold (test 8 in `test/two-members.test.ts`).
- **A reset the browser never saw.** A browser pins whatever key it first sees, so a new chat, or a browser opened after
  the reset, shows no `key_changed`. The API records when a member started the lost-everything reset
  (`app.chat_account.key_reset_at`) and, for 30 days, the door's name lookup carries it (`keyResetAt`). The conversation
  then shows a notice that it may not be them, which the member's "I've reviewed this" (or accepting the changed key)
  records in their own account data (`sh.unset.chat.reviewed_resets`, chat id to the reset's time), so no browser of
  theirs shows it again. The request form shows it too, before a new chat's first message is sent. The edge lets
  that one account-data write through (`client-allowlist.json`). It does not hold the composer: that hold is only for a
  key change this browser saw.
- **Verified people.** `isCrossSigningVerified()` marks the row and header; `wasCrossSigningVerified()` without it is a
  verified person's changed identity, the stronger hold (`verified_changed`), which only
  `withdrawVerificationRequirement` lifts.
