# 0004. Recovery proves identity inside unset first

Status: proposed. Date: 2026-12-15.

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

Everything below the summary and the quote is a proposal for Alex's review. Nothing is built until this record is accepted and
the open questions are answered.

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
  is unverified (open question 5).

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
- At least 128 random bits, shown in groups so it can be typed back. Stored only as a keyed hash.
- Using it ends it: the member gets a new one at once, shown the same way, and every other session is told.
- Kept server-side, as a keyed hash in Better Auth's verification table in Postgres, because the API is what checks
  it. It cannot live on the PDS: whoever controls the PDS account could replace it there, which is the attack it
  exists to stop. It is a verifier, not the member's data, and it is the only new row derived from a secret that this
  record adds.
- Lost or exposed, the member makes a new one from Settings › Security after a confirmation from 1 or 2; the old one
  stops working.
- Existing members get one through a dismissible prompt on Settings › Security and the dashboard until they save it.
- Better Auth's backup codes (`twoFactor`, `apps/api/src/adapters/auth/better-auth.ts:233-236`) already do part of
  this, but only for members who set up an authenticator. Whether the recovery key is built on them or on its own
  verification row is open question 2.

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
3. With none of 1 to 3, the page offers the email code. The session must be signed in within
   `FIRST_PASSKEY_SIGN_IN_S` (ten minutes, `better-auth.ts:42`), and the authorization asks for `account:email`. The
   API stores a new code for that session, calls `getSession` once, and sends the code only if `emailConfirmed` is
   `true`.
4. A right code starts the waiting period. During it, any of the member's sessions, or a link in the security-email
   notice, can cancel. When it ends, the session that asked (or a new one signed in at the PDS, if it lapsed) adds the
   new passkey, and the reset in open question 1 runs.
5. Notices go out when a code is sent, when the wait starts, and when the passkey is added.

## The three cases

These are the email-code answers; the factors in 1 to 3 do not depend on the PDS.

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
straight to the mailer for that one send, and never stored, logged, put in an error or sent to web.**

- `sendRecoveryCode` takes the member's DID and the mail's text, calls `getSession` once through `pdsCall` with its
  own deadline, as `createEmailCheck` does, and returns only `sent`, `not_sent`, `unknown_scope`, `unconfirmed` or
  `unavailable`. The address lives in one local constant for the length of that call.
- It is not stored anywhere: not in the user row, not in a verification row, not in a rate-limit key. The current
  `EmailCode` value holds the address it was sent to (`confirmations.ts:46-51`, written at `:246-252`), so recovery
  codes use their own value type without an address, and `sendEmailCode` is not reused as it is.
- The mailer's own failure is reported as `not_sent`, never as the transport's error text, which can quote the
  recipient.
- Tests prove it: after a sent, a refused and a failed send, no column of any table in the test database and no line
  of captured log output contains the address. A boundary rule allows a `getSession` call that reads `email` only in
  that file.
- Any second reader of the address needs a new record that supersedes this one.

## Code lifetime and limits

Proposed, for open question 7:

- Email codes: six digits, valid 10 minutes and 5 tries, bound to the session that asked, one send a minute: the
  existing `EMAIL_CODE_S`, `EMAIL_RESEND_S` and `EMAIL_CODE_TRIES` (`confirmations.ts:33-36`).
- Codes and the recovery key are stored as an HMAC-SHA256 under a key derived with HKDF from Better Auth's current
  secret, each with its own label, as email codes are since #921 (`codeHasher` in `confirmations.ts`; label
  `unset:email-code:v1`). Before #921 they were a bare SHA-256, which a six-digit code's million values reverse at
  once. A secret rotation leaves live codes unprovable, which costs a ten-minute code nothing; the recovery key's
  verifier is a long-lived row, so it is keyed on a secret that rotations keep (open question 7).
- The member-wide lockouts apply to codes and the recovery key alike: `codeFailuresKey` and `codeDayKey`
  (`better-auth.ts:69-71`, used against `LOCK_AFTER`, `LOCK_S` and `WRONG_CODES_A_DAY` at `confirmations.ts:28-32`).
  When the lockout's store cannot answer, recovery refuses: no code is checked and no key is tried.
- A daily send cap for PDS-address codes. Today's cap keys on a SHA-256 of the normalised address (`codeMailKey`,
  `better-auth.ts:57-58`). For recovery there are two choices:
  - **Key on the DID.** Nothing derived from the address is kept, but a PDS that lies about `emailConfirmed` can point
    many DIDs at one victim's inbox, each with its own daily sends.
  - **Key on a keyed hash of the address, kept for one day.** It stops that, and the hash cannot be reversed without
    the server key, but it bends the exception above.

  The proposal is the keyed hash for one day plus a per-DID cap, with the exception sentence widened if Alex agrees.
  Until he decides, the sentence stands and the cap keys on the DID.

## Notices

- An in-app notice to the member's other sessions, as a new sign-in gets (`olderSessionsOnly`,
  `apps/api/src/modules/notifications/service.ts:79`), under a new security reason members cannot turn off
  (`SECURITY_REASONS`, `apps/api/src/domains/notifications/settings.ts:27`): when the recovery key is used, when an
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
  two factors unset gave the member. The notices still go out, and the replacement key is shown only to that session.
- Accepted floor: someone who holds both the PDS password and the mailbox can complete the email path; only the wait,
  the notices and a cancel stand in the way.
- The email path depends on a mail provider. Until Alex chooses one (deferred on 2026-12-14), `sendMail` is undefined
  and every send answers `mail_unavailable` (`confirmations.ts:223-224`); the page says so. The factor paths work
  without mail.
- Mail goes through the provider-neutral `SendMail` seam (`apps/api/src/adapters/mail/index.ts:39`). This record
  names no provider.
- Once accepted, the head comments of `apps/api/src/adapters/atproto/pds/email-check.ts` and
  `apps/api/src/domains/identity/email.ts` link here.
- Rolling back: reverting this record changes no data. Reverting the build removes the pages, the recovery-key rows
  and the one function; no stored data holds an address. A reset that has run is one-way: methods it removed do not
  come back.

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

## Open questions

These are answered before this record is accepted.

1. **Old methods.** After recovery by the email code, are the old passkeys and other factors removed, or is one
   passkey only added? FA-003 needs the unwanted one gone. Proposal: after the email path, remove every passkey,
   authenticator and old recovery key once the new passkey is added, and make a new recovery key; after a path from 1
   to 3, remove nothing unless the member chooses.
2. **Recovery key form.** Its own random key in a verification row, or Better Auth's backup codes issued to every
   member at sign-up? Proposal: its own key, since backup codes come with the authenticator and are ten codes to keep.
3. **Waiting period.** How long before an email-only recovery takes effect? Proposal: 72 hours, as P11's deletion
   (`DELETE_WAIT_S`), cancellable from any session and from the security-email notice. It applies to every
   email-only recovery, a member who had no factor at all included, so a PDS sign-in alone never adds a passkey at
   once (FA-003).
4. **Sessions ended.** Which sessions end after a recovery: every other browser session, and every agent (decision
   0003, proposed in #911 and not yet merged, open question 3)? Proposal: all of both after the email path; after a
   factor path, the member chooses.
5. **Re-grant.** How does the re-grant ask the PDS to show the email permission again? Proposal: a new authorization
   with `prompt: "consent"` and the full `SCOPE`; test whether the reference PDS offers the optional scope again.
6. **P11 request.** Does a pending deletion request end when a recovery succeeds? Proposal: yes, with a notice.
7. **Numbers.** Code length, lifetime, tries and daily caps; the recovery key's length and format; the keyed-hash or
   DID cap question above; and the recovery key's hash key: derived from every versioned Better Auth secret and
   checked against each, or a dedicated sealed key that is never rotated without rehashing.
8. **Existing members.** Is the recovery-key prompt for existing members dismissible for good, or does it return?
   Proposal: it returns once a month until they save one.
9. **Staging and tests.** What staging's own PDS needs to send its confirmation mails (P11 step 1, waiting on the mail
   provider), and how the email path is tested against a PDS unset does not run. Proposal: integration tests against a
   fake PDS for each case, and one run against the reference PDS image with a mail catcher from the root
   `compose.yaml`. The factor paths are tested without mail.

## Revisit when

A PDS-independent way back appears, such as a member's own recovery key kept in a vault space, or atproto offers an
account-recovery flow apps can use. Also when Alex decides the daily cap's key: if he takes the keyed hash of the
address, supersede this record so the exception sentence says so.
