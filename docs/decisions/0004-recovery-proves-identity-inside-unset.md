# 0004. Recovery proves identity inside unset first

Status: accepted (2026-12-15, Alex on a voice call, answering the open questions one by one and then: "every answer
that we did that is relevant, send them to Ponytail"). Date: 2026-12-15.

## Context

A member confirms sensitive changes with a passkey, an authenticator app, backup codes or a security email they proved
to unset (`apps/api/src/adapters/auth/confirmations.ts`). A member who has lost every one of them has no way back to a
new passkey today. Work package P11 gave them a way out, not a way back: a deletion request that takes effect after 72
hours (`apps/api/src/adapters/auth/deletion-requests.ts`). A member with no method at all can add a first passkey from
any session signed in within ten minutes (`changeGateOf`, `confirmations.ts:109-115`), so whoever holds a fresh PDS
sign-in can add one, and the owner then cannot remove it without a method of their own.

The PDS sign-in is weaker than unset's own factors: its password and its two-factor options are the PDS provider's,
not unset's. unset will later hold things that need more than that, such as secure storage and encrypted file
transfer. So recovery cannot fall straight back to the PDS.

Terms from outside this repository: "work packages" (P11 and so on) and "decisions" (decision 5) are Alex's
2026-12-14 cleanup plan and the calls he made on it, kept with the project's planning notes. P11 built the locked-out
deletion request. FA-002 (a member locked out of every method) and FA-003 (an unwanted first passkey the owner cannot
remove) are findings from the same review. Code lines cited were checked on `staging` at 6dba34c, this branch's base, and rechecked unchanged at b174a19.

## Decision

Alex's direction of 2026-12-15 ("Yes" to this summary of his call), which refines decision 5:

1. Before changing two-factor settings or recovering a lost passkey, members prove it is them inside unset, with
   another passkey, an authenticator code or a recovery key. There is no straight fallback to the PDS.
2. Every member gets a recovery key at sign-up, like chat's.
3. Members are nudged to add more factors, such as a hardware security key or an authenticator app.
4. The email code stays as the weakest option, sent to the PDS's verified address, with a waiting period and a notice.

Decision 5 (2026-12-14), as the work package records it: "recovery by a single-use reset code sent to the email the
member's PDS says is verified; the member-proven security email stays first choice; the PDS is a side piece used only
for sign-in, any provider, and unset never depends on controlling it." The direction above keeps its email code and
its principle, and puts unset's own factors before it.

Alex's answers to the record's open questions (2026-12-15) are listed under Answers and are written into the sections
below.

## Threats

| Attacker                                             | Path                                                          | Safeguard                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Holds the member's PDS account (password or session) | Signs in, asks for the email code at the PDS address          | Not enough alone: unset's factors come first; the email path waits and notifies, and can be cancelled |
| Runs a PDS that lies about `emailConfirmed`          | Points accounts at any inbox                                  | Daily caps; at worst a code mail to a stranger, useless without the PDS session                       |
| Reads the member's mailbox                           | Has the code but no PDS session                               | The code is bound to the session that asked                                                           |
| Holds both the PDS password and the mailbox          | Runs the whole email path                                     | Only the wait, the notices and a cancel from any member session; accepted as the floor                |
| Finds or steals the recovery key                     | Uses it with a PDS sign-in                                    | Needs both; no wait (accepted, below); notices to other sessions                                      |
| Social engineering of the member or of unset staff   | Talks the member into reading out a code, or asks for a reset | Mails and the key's page say never to share them; no staff or admin reset exists                      |
| Compromised mail provider                            | Reads or redirects codes in transit                           | Same as mailbox access: no PDS session, no use; provider choice deferred                              |
| Guesses codes                                        | Tries many codes or keys in one session                       | Tries per code, member-wide lockouts, keyed hash at rest                                              |

## What atproto OAuth offers

- `account:email` is an optional scope. unset already asks for it (`ACCOUNT_EMAIL_SCOPE`,
  `apps/api/src/adapters/atproto/oauth/scopes.ts:80`, in `SCOPE` at `:122`) and does not require it: it is not in
  `REQUIRED_GRANT` (`:136-139`).
- `com.atproto.server.getSession` returns `email` and `emailConfirmed` only when the grant allows `account:email`, and
  leaves both out otherwise (`apps/api/src/adapters/atproto/pds/email-check.ts:1-4`, citing the PDS's
  `getSession.ts` `output()`).
- The answer is the PDS's word. unset cannot check it: a PDS run by the member, or by an attacker, can report any
  address as confirmed. This is why the email code is the weakest factor.
- The OAuth client can ask the authorization server to show its consent page again with `prompt: "consent"`
  (`apps/api/src/adapters/atproto/oauth/sign-in.ts:23`, `:57`). Whether every PDS then offers the optional scope again
  is unverified (answer 5).

## Order of methods

Every path starts with a session signed in at the member's PDS, which says who they claim to be. It never proves it
alone. Then, strongest first:

1. **Another passkey**, including a hardware security key registered as a passkey. A confirmation as today.
2. **An authenticator code**, or one of its backup codes. A confirmation as today.
3. **The recovery key.** A confirmation that may only be used to add a passkey and change factors (below).
4. **The proven security email**, if the member has one (`verifiedEmailOf`, `confirmations.ts:303-306`). A code as
   today (`sendCode`, `confirmations.ts:426-431`), but when it is the only factor used to replace lost ones, the
   waiting period applies.
5. **The PDS-verified email.** The weakest: a code to the address the PDS vouches for, with the waiting period and
   notices. Only when the member has none of 1 to 4 left.

Changing two-factor settings (adding or removing a passkey, the authenticator, the recovery key or the security email)
takes a confirmation from 1 to 3 when the member has one. Today any confirmation, the email codes included, opens it.

## Recovery key

- Made at sign-up, after the terms and before the first passkey, and shown once. The member copies, downloads or
  prints it, as chat's recovery key page does (PR #574), and confirms they saved it before going on.
- It is unset's own key, separate from chat's. Chat's key opens the member's Matrix key vault in the browser and never
  reaches a server (`apps/chat/src/matrix/recovery.ts`); unset's must be checked by the API, so unset keeps a keyed
  hash of it. One key for both would let the API see what opens the chat vault.
- Made in the browser: at least 128 random bits, shown in groups so it can be typed back. The API receives it only to
  compute or check its keyed hash, in memory, and never stores, logs or returns it.
- Using it ends it: it stops working, every other session is told, and the member is asked to make a new one. Nothing
  else changes on its own.
- The verifier is stored server-side, as a keyed hash in Better Auth's verification table in Postgres, because the API
  is what checks it. It cannot live on the PDS: whoever controls the PDS account could replace it there, which is the attack it
  exists to stop. It is a verifier, not the member's data, and it is the only new row derived from a secret that this
  record adds.
- Lost or exposed, the member makes a new one from Settings › Security after a confirmation from 1 or 2; the old one
  stops working.
- It is its own key, not Better Auth's backup codes (`twoFactor`, `apps/api/src/adapters/auth/better-auth.ts:233-236`),
  which come only with an authenticator and are ten codes to keep.
- Members with no recovery key on file see a dismissible prompt to make one, once a month, until they do.

## More factors

- Settings › Security counts the member's factors and suggests the next one: a second passkey on another device, a
  hardware security key, or an authenticator app. A hardware key is a passkey with WebAuthn's cross-platform
  attachment, which the passkey plugin already accepts (`better-auth.ts:237-242`).
- A member with only one factor besides the recovery key sees a quiet, dismissible reminder, not a block. No countdowns
  or repeated modals.

## Flow

1. The member signs in at their PDS and opens "I lost my passkey".
2. The page offers what they have left, in the order above. A confirmation from 1 to 3 lets that session add a new
   passkey at once, and changes nothing else until the member chooses.
3. With none of 1 to 3, the page offers a code to the proven security email if the member has one, sent as today
   (`sendCode`) with no PDS read and no PDS condition. Only with none of 1 to 4 does it offer the PDS address: the
   session must be signed in within `FIRST_PASSKEY_SIGN_IN_S` (ten minutes, `better-auth.ts:42`), and the
   authorization asks for `account:email`. The API stores a new code for that session, calls `getSession` once, and
   sends the code only if `emailConfirmed` is `true`.
4. A right code starts the 72-hour wait. During it, any of the member's sessions, or a link in the security-email
   notice, can cancel. When it ends, the session that asked adds one new passkey. If that session lapsed, a new session
   signed in at the PDS must first prove the mailbox again with a fresh code to the same address; the wait does not
   restart, but a PDS sign-in alone never inherits it. For the security email the address is the stored one; for the
   PDS address it is checked against the recovery's own keyed hash (below), and a changed address starts over. A
   finished wait lapses if no passkey is added within 7 days, as P11's `DELETE_WINDOW_S` does. That is the only thing an
   email-only recovery does: nothing is removed or reissued, and no session is ended. The member then removes an
   unwanted passkey (FA-003), makes a recovery key, or signs out other browsers and agents themselves, confirming with
   the new passkey.
5. Notices go out when a code is sent, when the wait starts, and when the passkey is added. A pending P11 deletion
   request ends when a recovery succeeds, with its own notice.

## The three cases

These are the PDS-address answers; the factors in 1 to 4 do not depend on the PDS.

| PDS answer                                                           | Code | What the member is told                                                                       |
| -------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------- |
| No scope: `unknown_scope`                                            | No   | Sign in again and allow email access (the re-grant).                                          |
| Address unconfirmed: `emailConfirmed: false`                         | No   | Confirm the address at your PDS and try again, or ask to delete the account (P11).            |
| PDS unavailable or timed out: `unavailable` (`email-check.ts:30-32`) | No   | Try again later. There is no fallback: no other address, no support reset, no admin override. |

A grant that died between sign-in and the read (`ended`, `email-check.ts:28-29`) sends nothing either; the member
signs in again.

## The narrow exception

Today the PDS address is "never read into a variable, kept or logged" (`email-check.ts:5`), and `/me/email/check`
tells web "the address itself is never read or kept" (`apps/api/src/modules/session/index.ts:316-318`). This record
makes one exception and no other:

**The PDS address is read once, by `sendRecoveryCode` in `apps/api/src/adapters/atproto/pds/recovery-mail.ts`, handed
straight to the mailer for that one send, and never stored, logged, put in an error or sent to web. The only value
derived from it is its keyed hash: kept one day for the daily send cap, and kept on a recovery in progress until it is
redeemed, cancelled or lapses, so a replacement session can only prove the same mailbox.**

- `sendRecoveryCode` takes the member's DID and the mail's text, calls `getSession` once through `pdsCall` with its
  own deadline, as `createEmailCheck` does, and returns only `sent`, `not_sent`, `unknown_scope`, `unconfirmed` or
  `unavailable`. The address lives in one local constant for the length of that call.
- It is not stored anywhere: not in the user row, not in a verification row. The send cap's key and the recovery's
  binding are its keyed hash, never the address. The current `EmailCode` value holds the address it was sent to
  (`confirmations.ts:46-51`, written at `:246-252`), so recovery codes use their own value type without an address,
  and `sendEmailCode` is not reused as it is.
- The mailer's own failure is reported as `not_sent`, never as the transport's error text, which can quote the
  recipient.
- Tests prove it: after a sent, a refused and a failed send, no column of any table in the test database and no line
  of captured log output contains the address. A boundary rule allows a `getSession` call that reads `email` only in
  that file.
- Any second reader of the address needs a new record that supersedes this one.

## Code lifetime and limits

- Email codes: six digits, valid 10 minutes and 5 tries, bound to the session that asked, one send a minute: the
  existing `EMAIL_CODE_S`, `EMAIL_RESEND_S` and `EMAIL_CODE_TRIES` (`confirmations.ts:33-36`).
- Email codes are an HMAC-SHA256 over session, purpose and code, under a key derived with HKDF from Better Auth's
  current secret, as they are on staging since #921 and #932 (`codeHasher` in `confirmations.ts`). A rotation leaves
  live codes unprovable, which costs a ten-minute code nothing.
- The recovery key's verifier and the address hashes (send cap and recovery binding) use a pepper, as the OWASP
  Password Storage Cheat Sheet recommends: a dedicated server-side secret kept apart from the other app secrets and
  from the database, versioned so it can be rotated. Each verifier records its pepper version; older versions are kept
  until every verifier made with them has been replaced.
- The member-wide lockouts apply to codes and the recovery key alike: `codeFailuresKey` and `codeDayKey`
  (`better-auth.ts:69-71`, used against `LOCK_AFTER`, `LOCK_S` and `WRONG_CODES_A_DAY` at `confirmations.ts:28-32`).
  When the lockout's store cannot answer, recovery refuses: no code is checked and no key is tried.
- A daily send cap for PDS-address codes, keyed on the address's peppered hash and kept one day, plus a per-DID cap,
  so a PDS that lies about `emailConfirmed` cannot point many accounts at one inbox. Today's cap for security-email
  codes keys on a bare SHA-256 of the normalised address (`codeMailKey`, `better-auth.ts:57-58`) and moves to the
  same peppered hash.

## Notices

- An in-app notice to the member's other sessions, as a new sign-in gets (`olderSessionsOnly`,
  `apps/api/src/modules/notifications/service.ts:79`), under a new security reason members cannot turn off
  (`SECURITY_REASONS`, `apps/api/src/modules/preferences/notification-settings/settings.ts:27`): when the recovery key is used, when an
  email code is sent, when a wait starts and when a passkey is added through recovery.
- A mail to the proven security email, if the member has one, for the same events.
- A mail to the PDS address only inside the single read that sends the code.

Each says what to do if it was not the member: cancel from any signed-in session, make a new recovery key, and change
the PDS password.

## Principle

Decision 5's principle, word for word: "the PDS is a side piece used only for sign-in, any provider, and unset never
depends on controlling it." This record adds: the PDS sign-in says who someone claims to be; unset's own factors prove
it.

## Consequences

- A member who still has any of their own factors, the recovery key included, recovers at once without the PDS
  vouching for anything.
- Holding the member's PDS account is no longer enough to take over their unset factors: it needs one of unset's
  factors, or the email code, its wait and its notices.
- Sign-up gains a step: saving the recovery key. It is the one new screen members see; Settings › Security gains the
  key's row and the factor suggestion.
- A member with no factor left, no security email and no PDS email access has only P11's deletion.
- Accepted risk: the recovery key with a PDS sign-in adds a passkey at once, with no wait, because together they are
  two factors unset gave the member. The notices still go out.
- Accepted floor: someone who holds both the PDS password and the mailbox can complete the email path; only the wait,
  the notices and a cancel stand in the way.
- The email path depends on a mail provider. Until Alex chooses one (deferred on 2026-12-14), `sendMail` is undefined
  and every send answers `mail_unavailable` (`confirmations.ts:223-224`); the page says so. The factor paths work
  without mail.
- Mail goes through the provider-neutral `SendMail` seam (`apps/api/src/adapters/mail/index.ts:39`). This record
  names no provider.
- The head comments of `apps/api/src/adapters/atproto/pds/email-check.ts` and `apps/api/src/shared/identity/email.ts`
  link here.
- A new deploy secret: the pepper, with its own file and versions, beside Better Auth's.
- Rolling back: reverting this record changes no data. Reverting the build removes the pages, the recovery-key rows
  and the one function; no stored data holds an address. Recovery removes nothing, so there is nothing to restore.

## Alternatives considered

- **The email code to the PDS address as the main path** (an earlier proposal). Simpler, but it makes the PDS
  account enough to replace every unset factor.
- **Support or an admin resets the methods.** Staff would become a way into every account, and unset has no support
  process for it.
- **Recovery that relies on controlling the PDS**, such as unset's own PDS sending the mail. Ruled out by the
  principle: members use any provider.
- **One recovery key for unset and chat.** Fewer things to save, but the API would see what opens the chat vault.
- **Store the PDS address after one read.** Simpler sends and notices, but it keeps personal data unset does not
  need.

## Answers

Alex, 2026-12-15, on a voice call:

1. **Old methods.** Nothing is removed or reissued after an email-only recovery. It allows one step, adding one
   passkey; the member manages factors and the recovery key themselves afterwards.
2. **Recovery key form.** Two keys: unset's own recovery key, made in the browser, of which the server keeps only a
   keyed hash, and chat's, which never leaves the device. Not Better Auth's backup codes.
3. **Waiting period.** 72 hours for an email-only recovery, cancellable from any signed-in session or the security
   email. Alex: "may have to soften that a bit, it feels a bit hard". On the list of decisions to revisit.
4. **Sessions ended.** None automatically. After any recovery the member chooses whether to sign out other browsers
   and agents.
5. **Re-grant.** A new authorization with `prompt: "consent"` and the full `SCOPE`, then a test that the reference PDS
   really offers the optional scope again.
6. **P11 request.** A successful recovery cancels a pending deletion request, with a notice.
7. **Numbers.** Today's code limits stay; sends to PDS addresses are capped by a keyed hash of the address kept one
   day. The verifier key follows OWASP: a dedicated, versioned server-side pepper apart from the other secrets.
8. **Existing members.** Members with no recovery key on file get the prompt once a month until they make one.
9. **Staging and tests.** A fake PDS for each case, plus one run against the reference PDS image with a mail catcher
   from the root `compose.yaml`. The factor paths need no mail. Staging's own PDS mail waits on the mail provider
   (P11 step 1).

## Revisit when

A PDS-independent way back appears, such as a member's own recovery key kept in a vault space, or atproto offers an
account-recovery flow apps can use. Also when the 72-hour wait is softened (answer 3): a shorter wait supersedes this
record.

## Note, 2026-12-23

The rule for changing two-factor settings is built, with its notices. They go to every session but the acting one, later
ones included, rather than to older sessions only: an owner whose browsers were ended first, and who signs in again
afterwards, would never see a notice kept to older sessions. The recovery key and the way back through a mailed code are
not built yet.
