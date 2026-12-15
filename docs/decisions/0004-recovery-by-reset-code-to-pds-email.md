# 0004. Recovery by a reset code to the PDS-verified email

Status: proposed. Date: 2026-12-15.

## Context

A member confirms sensitive changes with a passkey, an authenticator app, backup codes or a security email they proved
to unset (`apps/api/src/adapters/auth/confirmations.ts`). A member who has lost every one of them has no way back to a
new passkey today. Work package P11 gave them a way out, not a way back: a deletion request that takes effect after 72
hours (`apps/api/src/adapters/auth/deletion-requests.ts`). A member with no method at all can add a first passkey from
any session signed in within ten minutes (`changeGateOf`, `confirmations.ts:109-115`), so whoever holds a fresh PDS
sign-in can add one, and the owner then cannot remove it without a method of their own. This record decides how both
end, without an admin override and without unset controlling the member's PDS.

Terms from outside this repository: "work packages" (P11 and so on) and "decisions" (decision 5) are Alex's
2026-12-14 cleanup plan and the calls he made on it, kept with the project's planning notes. P11 built the locked-out
deletion request. FA-002 (a member locked out of every method) and FA-003 (an unwanted first passkey the owner cannot
remove) are findings from the same review. Code lines cited were checked on `staging` at b174a19.

## Threats

| Attacker                                             | Path                                                          | Safeguard                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Holds the member's PDS account (password or session) | Signs in fresh, gets the code at the PDS address              | Waiting period with cancel (open question 2), notices to other sessions and security email |
| Runs a PDS that lies about `emailConfirmed`          | Points accounts at any inbox                                  | Daily caps; at worst a code mail to a stranger, which is useless without the PDS session   |
| Reads the member's mailbox                           | Has the code but no PDS session                               | The code is bound to the session that asked                                                |
| Social engineering of the member or of unset staff   | Talks the member into reading out a code, or asks for a reset | Mail says never to share the code; no staff or admin reset exists                          |
| Compromised mail provider                            | Reads or redirects codes in transit                           | Same as mailbox access: no PDS session, no use; provider choice deferred                   |
| Guesses codes                                        | Tries many codes in one session                               | 5 tries a code, member-wide lockouts, keyed hash at rest                                   |

## Decision

Alex's decision 5 (2026-12-14), as the work package records it: "recovery by a single-use reset code sent to the email
the member's PDS says is verified; the member-proven security email stays first choice; the PDS is a side piece used
only for sign-in, any provider, and unset never depends on controlling it."

The sections below are how that is built. Everything in them past the quote is a proposal for Alex's review, not his
decision. Nothing is built until this record is accepted and the open questions are answered.

## What atproto OAuth offers

- `account:email` is an optional scope. unset already asks for it (`ACCOUNT_EMAIL_SCOPE`,
  `apps/api/src/adapters/atproto/oauth/scopes.ts:80`, in `SCOPE` at `:122`) and does not require it: it is not in
  `REQUIRED_GRANT` (`:136-139`). A member can sign in without allowing it.
- `com.atproto.server.getSession` returns `email` and `emailConfirmed` only when the grant allows `account:email`, and
  leaves both out otherwise (`apps/api/src/adapters/atproto/pds/email-check.ts:1-4`, citing the PDS's
  `getSession.ts` `output()`). A missing `emailConfirmed` therefore means a grant without the scope, not an unconfirmed
  address.
- The answer is the PDS's word. unset cannot check it: a PDS run by the member, or by an attacker, can report any
  address as confirmed. The flow below treats the PDS address as exactly as trustworthy as the PDS sign-in it rides on.
- The OAuth client can ask the authorization server to show its consent page again with `prompt: "consent"`
  (`apps/api/src/adapters/atproto/oauth/sign-in.ts:23`, `:57`). Whether every PDS then offers the optional scope again
  is unverified (open question 4).

## Order of methods

1. **The security email**, when the member proved one (`verifiedEmailOf`, `confirmations.ts:303-306`). The existing
   confirmation code goes to it (`sendCode`, `confirmations.ts:426-431`), and a right code is a confirmation like any
   other, so the member can add a passkey with it today.
2. **The PDS address**, only when the member has no proven security email, or says it no longer works. unset cannot
   tell "no longer works" from "the member would rather not use it", so the second path is open to anyone who holds a
   fresh PDS sign-in. Its safeguards are the waiting period and the notices below, not the order.

Passkeys, the authenticator app and backup codes are not part of recovery: a member who still has one confirms with it.

## Flow

1. On the lost-methods page, the member signs in again at their PDS. This makes a fresh session, signed in within
   `FIRST_PASSKEY_SIGN_IN_S` (ten minutes, `apps/api/src/adapters/auth/better-auth.ts:42`), and the authorization asks
   for `account:email`.
2. On that fresh session the API stores a new code for it, then calls `getSession` once. Only if `emailConfirmed` is
   `true` does it send the code to `email`. Any other answer sends nothing (the three cases).
3. The member enters the code in the same session. A right code lets that one session add one new passkey, after the
   waiting period if one is chosen (open question 2). The code is used up whether the passkey is added or not.
4. The notices below go out when the code is sent and again when the passkey is added.

## The three cases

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
  of captured log output contains the address; an integration test reads every text column for it. A boundary rule
  allows a `getSession` call that reads `email` only in that file.
- Any second reader of the address needs a new record that supersedes this one.

## Code lifetime and limits

Proposed, for open question 6:

- Six digits, as the confirmation codes are (`confirmations.ts:245`).
- Stored as a keyed hash (HMAC with a sealed server key), not a bare SHA-256. A six-digit code has a million values,
  so today's bare `sha256(code)` (`confirmations.ts:247`) is reversed in moments by anyone who can read the
  verification table. The same change should reach the existing email codes, as its own pull request.
- Valid for 10 minutes and 5 tries, bound to the session that asked, one send a minute: the existing
  `EMAIL_CODE_S`, `EMAIL_RESEND_S` and `EMAIL_CODE_TRIES` (`confirmations.ts:33-36`).
- The member-wide lockouts apply: `codeFailuresKey` and `codeDayKey` (`better-auth.ts:69-71`, used against
  `LOCK_AFTER`, `LOCK_S` and `WRONG_CODES_A_DAY` at `confirmations.ts:28-32`).
- A daily send cap. Today's cap keys on a SHA-256 of the normalised address (`codeMailKey`, `better-auth.ts:57-58`), so
  one inbox gets at most five codes a feature a day, whichever accounts ask. For recovery there are two choices:
  - **Key on the DID.** Nothing derived from the address is kept. But a PDS that lies about `emailConfirmed` can point
    many DIDs at one victim's inbox, and each DID gets its own five a day.
  - **Key on a keyed hash of the address, kept for one day.** It stops that, and the hash cannot be reversed without
    the server key. It is still a value derived from the address, so it bends the exception above.

  The proposal is the keyed hash for one day, with a per-DID cap as well, and the exception sentence widened to say so
  if Alex agrees. Until he decides, the sentence above stands and the cap keys on the DID.

## Notices

When a code is sent, and again when a passkey is added through one:

- An in-app notice to the member's other sessions, as a new sign-in gets (`olderSessionsOnly`,
  `apps/api/src/modules/notifications/service.ts:79`), under a new security reason that members cannot turn off
  (`SECURITY_REASONS`, `apps/api/src/domains/notifications/settings.ts:27`).
- A mail to the proven security email, if the member has one, even when they said it no longer works.
- A mail to the PDS address, only inside the same single read that sends the code. The "passkey added" notice comes
  after that read, so it would need a second read and does not go to the PDS address unless the exception is widened.

Each notice says what to do if it was not the member: cancel from any signed-in session (if a waiting period is
chosen) and change the PDS password.

## Principle

Decision 5's principle, word for word: "the PDS is a side piece used only for sign-in, any provider, and unset never
depends on controlling it."

## Consequences

- A member who has lost every method can get a new passkey without anyone at unset acting, through any PDS that
  supports `account:email`.
- Whoever controls the member's PDS account can also recover, since the PDS both signs in and vouches for the address.
  A passkey then no longer guards against a taken-over PDS account by itself; the waiting period and notices do. This
  is the cost of "unset never depends on controlling it".
- A member whose PDS does not offer `account:email`, or who never confirmed an address there, has only P11's deletion.
- Recovery depends on a mail provider. Until Alex chooses one (deferred on 2026-12-14), `sendMail` is undefined and
  every send answers `mail_unavailable` (`confirmations.ts:223-224`); the page says so.
- The mail goes through the provider-neutral `SendMail` seam (`apps/api/src/adapters/mail/index.ts:39`). This record
  names no provider.
- Once accepted, the head comments of `apps/api/src/adapters/atproto/pds/email-check.ts` and
  `apps/api/src/domains/identity/email.ts` link here, since their "never read" no longer holds without an exception.
- Rolling back: reverting this record changes no data. Reverting the build removes the page and the one function; no
  stored data holds an address to clean up. A reset that has run is one-way: methods it removed (open question 1) do not
  come back.

## Alternatives considered

- **Support or an admin resets the methods.** Ruled out by the work package: unset staff would become a way into every
  account, and it needs a support process unset does not have.
- **Recovery that relies on controlling the PDS**, such as unset's own PDS sending the mail. Ruled out by the
  principle: members use any provider.
- **Store the PDS address after one read.** Simpler sends and notices, but it is personal data unset does not need to
  keep, and it breaks the rule the exception narrows.
- **Make `account:email` required.** Out of scope; it would refuse sign-in to members whose PDS does not offer it.
- **Only the security email, no PDS path.** Leaves every member without one locked out, which is the problem.

## Open questions

These are answered before this record is accepted.

1. **Old methods.** Does a reset remove the old passkeys and other methods, or only add one? FA-003: an owner shut out
   by someone else's first passkey needs that passkey gone. Proposal: remove every passkey, authenticator app and
   backup code once the new passkey is added; keep the proven security email, which gets the notice.
2. **Waiting period.** Is there a wait between the right code and the new passkey taking effect, and can another
   session cancel it? Whoever holds the PDS sign-in can also receive the mail. Proposal: 72 hours, as P11's deletion
   (`DELETE_WAIT_S`), cancellable from any session and by a link in the security-email notice; no wait for a member who
   had no method at all.
3. **Sessions ended.** Which sessions end after a reset: every other browser session, and every agent (decision
   0003, proposed in #911 and not yet merged, open question 3)? Proposal: all of both.
4. **Re-grant.** How does the re-grant ask the PDS to show the email permission again? Proposal: a new authorization
   with `prompt: "consent"` and the full `SCOPE`; test whether the reference PDS shows the optional scope again, and
   what the page says when a PDS does not.
5. **P11 request.** Does a pending deletion request end when a reset succeeds? Proposal: yes, with a notice, since
   the member who asked for it can confirm again.
6. **Numbers.** Exact code length, lifetime, tries and daily caps, and the keyed-hash or DID question above.
7. **Staging and tests.** What staging's own PDS needs to send its confirmation mails (P11 step 1, waiting on the mail
   provider), and how this is tested against a PDS unset does not run. Proposal: integration tests against a fake PDS
   for each case, and one run against the reference PDS image with a mail catcher, as the root `compose.yaml` services
   allow.

## Revisit when

A PDS-independent recovery becomes possible, such as a member's own recovery key in a vault space, or atproto offers
an account-recovery flow apps can use: write the record that adds it, and supersede this one if the order of methods
changes. Also when Alex decides the daily cap's key: if he takes the keyed hash of the address, supersede this record
so the exception sentence says so.
