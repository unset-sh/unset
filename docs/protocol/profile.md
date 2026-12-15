---
title: Portable profile protocol
description: A draft contract for personal relationships, private audiences, and access across compatible applications.
params:
  doc_kind: reference
draft: true
---

This draft describes how a person could carry their profile, friends, close friends, and sharing rules between compatible applications. The person's decentralised identifier (DID) is the profile identity. Applications interpret a shared contract; they do not need Unset's database to reconstruct the relationships.

**Status: proposed protocol semantics, not an implemented or published protocol.** The agreed product rules are that friendship requires mutual consent, close friends are a private subset of accepted friends, and ending friendship removes close-friends membership. The record shapes, host interface, and custom policy identifier remain undecided. Names in the proposed catalog below are conceptual names, not new Lexicon identifiers.

This page is for application and host implementers familiar with AT Protocol records and permissioned spaces. Read the model and example first; use the ownership, enforcement, and conformance sections when evaluating an implementation.

## The model

A personal profile belongs to one DID. It does not require a separate group account. Its relationship records express actions taken by their authors; its audience memberships express the profile owner's sharing choices. Its space policies determine access to content.

These facts can overlap without becoming one exclusive role:

| Fact                                     | Authority          | Meaning                                                                                        |
| ---------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| Alice follows Bob                        | Alice              | A directional relationship; Bob does not need to accept it.                                    |
| Alice and Bob are friends                | Alice and Bob      | Both agreed to the same friendship instance, and neither has ended it.                         |
| Alice includes Bob in close friends      | Alice              | Alice selected Bob from her accepted friends; this says nothing about Bob's private selection. |
| Bob can read Alice's close-friends space | Alice's space host | The current access rule is satisfied, including the friendship prerequisite.                   |

Following does not imply friendship. Friendship does not require a separate follow. Close-friends membership never implies reciprocal closeness. A display tag has no access effect unless a documented policy explicitly gives it one.

The proposed access decision has three inputs:

```text
Verified relationship evidence ──┐
                                ├── Policy evaluation ──> Allow or deny a space operation
Owner's audience selection ──────┤
Space's declared access rules ───┘
```

The arrows show inputs to an access decision, not network calls. A host must be able to establish the relevant evidence without trusting the requesting application's statement that someone is a friend.

## Historical baseline before friendship strengthening

The [friendship implementation guide](friendship.md) supersedes this section for the current working tree. The remainder of this profile document is a broader proposal, including close-friends policies that are not implemented.

The baseline below was inspected in the local `search-results` checkout at commit `5c54ca857741904ca3a07c2f4f34e26ae29c6737` on 5 December 2026. The referenced graph and space sources were unchanged in that working tree. This is source evidence, not a live host compatibility test.

| Current contract                                   | Behaviour                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `sh.unset.graph.follow`                            | The follower keeps their side in their private space. The application also updates the followed person's followers space.      |
| `sh.unset.graph.friend`                            | Each participant keeps a private `pending` or `accepted` record.                                                               |
| `sh.unset.graph.friendRequest`, `answer`, `notice` | Requests travel through an inbox; answers are private; notices update the other person's side when their inbox is processed.   |
| `sh.unset.space.followers`, `friends`, `chosen`    | Separate DID lists grant read access through `com.atproto.memberspace.policy`. They are not named roles evaluated by the host. |
| `sh.unset.space.chosen`                            | The owner can select anyone. It is not a close-friends subset.                                                                 |

The [graph implementation](https://github.com/unset-sh/unset/blob/5c54ca857741904ca3a07c2f4f34e26ae29c6737/apps/api/src/domains/graph/graph.ts) uses timestamps to decide whether notices apply to current records. The [space adapter](https://github.com/unset-sh/unset/blob/5c54ca857741904ca3a07c2f4f34e26ae29c6737/apps/api/src/adapters/atproto/pds/space-repo.ts) writes explicit read/write memberships. There is no implemented close-friends policy or host-level relationship evaluator in those paths.

The proposed protocol cannot treat a private `accepted` record alone as proof of mutual consent. It also cannot depend on someone opening Unset to make revocation effective.

## Proposed records and their owners

The wire format must preserve these responsibilities. A final schema may combine records when it preserves authorship, privacy, and lifecycle rules.

| Conceptual record              | Writer             | Storage and readers                                                            | Required meaning                                                                                                       |
| ------------------------------ | ------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Profile capability declaration | Profile owner      | Discoverable account metadata; no relationship list                            | Supported protocol version and where compatible clients discover the relevant spaces and host capabilities.            |
| Follow                         | Follower           | Follower-owned repository; private by default                                  | Target DID and a stable relationship identity. Recipient delivery and verification must not require public disclosure. |
| Friendship request             | Requester          | Requester-owned record delivered through recipient's private inbox             | Target DID and a unique request identity. Re-requesting creates a new instance.                                        |
| Friendship acceptance          | Acceptor           | Acceptor-owned evidence readable by the participants and authorised evaluators | Exact request identity and revision being accepted, with both participant DIDs.                                        |
| Friendship termination         | Either participant | Author-owned evidence available to the counterpart and authorised evaluators   | Ends that friendship instance, including its dependent access.                                                         |
| Close-friends selection        | Profile owner      | Owner-private space; owner-authorised apps and evaluator only                  | Selected DID and the specific friendship instance on which selection depends.                                          |
| Space policy                   | Space authority    | Published through the space's policy mechanism, subject to its access rules    | Which relationship or audience permits which operation, and the policy version.                                        |

Private does not mean public-repository records with hidden UI. Each private fact needs a storage and read-authorisation mechanism. The eventual host protocol must provide evaluators access to the minimum evidence they need, without exposing a person's complete graph or close-friends list to other members. A compatible app receives only the access its user authorises. Receiving access to content may reveal that the recipient qualifies for an audience; it must not reveal everyone else in that audience.

Repository authorship and record revision must be verified. References must distinguish a record's address from the exact revision accepted. A content identifier can identify a revision, but cannot by itself establish that the revision is still current. Wall-clock timestamps are display and ordering aids, not sufficient replay protection.

## Relationship lifecycle

The following requirements are normative for this draft's intended behaviour, not claims about current schemas.

1. A request names the intended counterpart and a new friendship instance. Retrying delivery preserves that identity.
2. Only the named counterpart can accept it. Acceptance binds the exact request revision. A withdrawn, superseded, or already terminated instance cannot become active through a late acceptance.
3. Either participant can end the instance without the other's approval. Termination takes precedence over delayed acceptance or duplicate delivery for that instance.
4. Close-friends selection is permitted only for a verified active friendship. Selection binds that instance rather than merely the other person's DID.
5. Ending friendship invalidates dependent close-friends access and removes the selection from active membership. Record cleanup may follow, but stale selection must not authorise access.
6. Re-friending creates a new instance. It never restores an old close-friends selection; the owner must select the person again.

Simultaneous requests need a deterministic resolution rule before interoperable schemas ship. Clients must not silently turn two pending requests into acceptance unless that behaviour is explicitly specified as consent. Duplicate processing must be idempotent. Retries and recovery must not overwrite a newer friendship instance.

Blocks override relationship-derived access to the blocker's spaces. A follow or close-friends grant cannot bypass a block. Unblocking does not recreate a friendship or restore close-friends membership. Muting affects presentation and notifications, not access. The final policy contract must specify the scope of blocking separately from ordinary audience grants.

## Example: changing applications and ending friendship

This is an illustrative lifecycle, not executable record JSON.

Alice uses App A and Bob uses App B. Alice requests friendship under instance `friendship-1`; Bob accepts that instance. Alice privately selects Bob as a close friend, linked to `friendship-1`. Her close-friends space grants read access only when both the selection and the friendship are valid.

Alice then opens App C. With her permission, App C reads the same profile records and policy. It can show Bob as a friend and close friend without importing an Unset database or receiving Bob's private audience selections.

Bob ends `friendship-1`. When Alice's evaluator establishes that termination, it denies Bob new access based on that friendship and invalidates her close-friends selection. The result does not depend on Alice opening App A. If they later establish `friendship-2`, Bob is a friend again but remains outside Alice's close friends until she selects him again.

If Alice's host cannot establish current remote evidence, the outcome depends on the protocol's explicit freshness guarantee below. An implementation must not claim immediate global revocation from asynchronous notices alone.

## Who enforces the rules

### Reuse standard membership operations first

The [Spaces guide](https://atproto.com/guides/spaces) explicitly allows applications to reuse the social boundaries of a space. Portability therefore does not, by itself, require a custom policy. The proposed starting point is to retain baseline member spaces for the actual friends and close-friends access lists, and publish the shared relationship and lifecycle contract that compatible apps follow.

For each profile, the owner is the authority of their audience spaces. Accepted friends receive read membership in the friends space. The owner may additionally admit an accepted friend to the close-friends space. Ending friendship removes that DID from both spaces through `com.atproto.memberspace.removeMembers`. Each counterpart remains responsible for their own spaces; an app cannot edit the other person's memberships without the appropriate authorisation.

The [moderation guide](https://atproto.com/guides/moderating-spaces#takedowns-and-removing-members) also names `com.atproto.space.removeWriter` for removing accounts. Writer-set removal concerns whose records participate in space sync; it must not be treated as a substitute for revoking a reader's membership. Unset's existing audience lists grant read-only access, so membership removal is the primary operation for this design. A future space that admits contributions must also account for writer removal, with the exact supported host behaviour verified before implementation.

These operations supply access-control primitives, not mutual-consent evidence or automatic cascading removal across separate spaces. The shared contract must still define how friendship termination reaches the responsible authorities, invalidates close-friends selection, and completes both removals after partial failure. A custom policy remains an option if host-enforced cross-space prerequisites are required; it is not a prerequisite for another app to understand or reuse the friends list.

This recommendation concerns restricted spaces. Public read access cannot be removed from a person merely by removing their membership. Neither removal operation deletes their account or retracts copies of content they already obtained.

### Enforcement responsibilities

AT Protocol also defines a third baseline option: [`com.atproto.managedspace.policy`](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data#managedspace). It delegates access decisions to a `managingApp`, identified by a DID service reference. The space authority calls that service's `checkAccess` method; the service returns independent read and write decisions. This allows a shared relationship evaluator without a custom policy type on the PDS. The evaluator must still implement the portable evidence, privacy, freshness, and revocation contract; the native policy does not supply friendship semantics. Its availability becomes part of access availability, and portability requires a documented way to replace the evaluator without losing authoritative relationship state.

The choice is therefore between explicit native member lists, native delegated evaluation, and a custom host policy—not only member lists versus a custom host. Baseline support is a protocol requirement, not evidence that the deployed PDS has been tested for these operations.

| Responsibility                                  | Compatible application         | Baseline member-space host                 | Proposed policy-aware host                  |
| ----------------------------------------------- | ------------------------------ | ------------------------------------------ | ------------------------------------------- |
| Explain relationships and collect consent       | Yes                            | No application semantics                   | Validates permitted state transitions       |
| Understand close friends as a friendship subset | Yes                            | No                                         | Yes                                         |
| Enforce explicit per-space read/write entries   | May request changes            | Yes                                        | As its supported policy defines             |
| Evaluate mutual relationship evidence           | May maintain a projection      | No                                         | Yes, through a specified evidence interface |
| Prevent stale selection granting new access     | Must reconcile projected lists | Cannot infer the relationship prerequisite | Must evaluate the prerequisite              |

Baseline hosts remain useful for a compatibility implementation: an authorised application translates audience membership into explicit member lists. That implementation must identify its reconciliation responsibility and weaker revocation guarantees. Multiple apps must not independently overwrite the same lists from stale views.

A custom policy would move relationship evaluation to supporting hosts. Publishing its Lexicon does not install that behaviour on a PDS. Clients must discover support and refuse unsupported operations rather than silently downgrade a private space to public access or claim equivalent enforcement. The policy's name, version negotiation, evaluator interface, and supported host implementation are not defined yet.

### Freshness, failures, and revocation

Across hosts, revocation is an observation and credential-validity problem as well as a record change. A policy-aware host must define how it learns current relationship state, bounds cached evidence, and expires or revokes previously issued space credentials. An asynchronous notice is a hint to re-evaluate authoritative evidence, not proof that all hosts have applied the change.

The proposed default is to deny new relationship-derived access when required evidence cannot be validated within the declared freshness bound. The bound and credential semantics must be settled before a host claims conformance. Availability during a remote outage is therefore a deliberate trade-off, not an undocumented exception.

Within an authority's own host, accepting a termination must invalidate dependent local grants before reporting successful completion. Cross-host completion must distinguish local success from pending remote propagation. Durable retries, version-aware updates, and reconciliation must finish partial work without waiting for a user to open an inbox.

Revocation controls future authorised retrieval. It cannot retract plaintext, downloads, screenshots, or other copies already obtained. No migration or policy can promise otherwise.

## Migration and compatibility

The portable state consists of user-owned relationship evidence, audience selections, the space policies, and the records they protect. Operational queues and caches are derived state; a replacement implementation must be able to reconstruct them from the portable contract.

Changing applications on a compatible host must preserve those facts. Changing hosts additionally requires the destination to support the relevant space and policy semantics. Account migration alone is not proof of custom-policy compatibility. Before moving, clients must verify destination capabilities, transfer the required records and policy, and re-establish the evidence and credential mechanisms. Missing support must be reported before the move; it must not broaden access.

Existing `chosen` membership must remain a separate audience unless its owner explicitly converts eligible members to close friends. Existing friendship records and timestamp-based notices need a migration rule that establishes mutual evidence; a one-sided `accepted` value must not be promoted automatically. Existing clients must not be allowed to restore access by writing obsolete state after migration. Deployment ordering, write restrictions, and any new NSIDs must be specified with the final schema changes.

## Conformance examples

These are required observable outcomes for future fixtures, not tests that currently pass.

| Scenario                                            | Required result                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Another app reads an authorised profile             | It reconstructs the same relationships and owner-private selections without Unset database access.                              |
| Owner selects a pending requester as a close friend | Selection is rejected; no close-friends access is granted.                                                                      |
| Either person ends an active friendship             | That instance and its dependent close-friends membership cease to authorise new access under the declared revocation guarantee. |
| A delayed acceptance arrives after termination      | It cannot reactivate the terminated instance.                                                                                   |
| The pair become friends again                       | Old close-friends membership remains invalid.                                                                                   |
| Two apps concurrently modify a selection            | Version-aware conflict handling prevents stale writes restoring revoked access.                                                 |
| A recipient requests the close-friends roster       | Owner-private selections are not disclosed.                                                                                     |
| The remote evidence source is unavailable           | Access follows the documented freshness rule and never treats unknown as accepted.                                              |
| A destination host lacks policy support             | Migration or operation reports incompatibility without changing privacy.                                                        |
| A blocked person still has an old audience record   | That record cannot override the blocker's denial.                                                                               |

## Decisions still needed for the wire contract

The design is ready for a schema proposal only after choosing the proof storage and evaluator read permissions, record keys and revision references, concurrent-request resolution, revocation freshness and credential rules, and the policy discovery interface. Those choices determine whether baseline hosts can provide a sufficient compatibility mode and what a policy-aware host must implement.

This draft does not introduce a general role-definition language. Followers, friends, and close friends have different authorities and prerequisites; combining them into an arbitrary `roles` array would hide those distinctions. Additional owner-defined audiences can be considered later without weakening the agreed close-friends rule.

## Relationship to community specifications

### What the group handshake actually provides

Atmosphere Groups separates admission from confirmation. A person calls [`org.atgrp.requestJoin`](https://www.atmospheregroups.org/spec/lexicons/org-atgrp-requestJoin/) with service authentication as themselves. An open join policy or valid invite admits them immediately; otherwise the host queues the request. Admission creates a group-authored membership in the members space. The person then writes their own [`confirmation`](https://www.atmospheregroups.org/spec/lexicons/org-atgrp-confirmation/) in that space, in their own repository. Confirmation controls roster appearance, not access; the membership and roles supply access authority.

Leaving uses a narrow authenticated operation: [`org.atgrp.leaveGroup`](https://www.atmospheregroups.org/spec/lexicons/org-atgrp-leaveGroup/) allows the caller to have the host delete their own group-authored membership. The caller should also delete their confirmation. They do not receive general write access to group-owned records. This is a useful alternative to requiring one user's application to hold another user's OAuth grant.

For a personal friendship protocol, a corresponding self-withdrawal operation is a design option, not an existing native friendship API. A responsible service could authenticate either participant, terminate only the named friendship instance, and revoke its dependent local memberships using the authority it legitimately holds. It cannot directly change the other person's spaces without that authority; cross-host propagation and failure handling remain necessary. The Groups pattern therefore supplies a useful authorisation boundary, not an atomic two-profile transaction.

The inspected confirmation schema contains `createdAt` and uses the key `self`; it does not bind a particular membership revision. The generation-bound friendship evidence proposed above is an additional Unset requirement and must not be attributed to Atmosphere Groups.

### Scope of reuse

[Atmosphere Groups](https://www.atmospheregroups.org/spec/) is the reference for explicit ownership, membership, policy, and host responsibilities. Its group has a separate DID; its `org.atgrp.policy` is a peer of baseline policies and requires a supporting group host. Its confirmation record gates roster appearance, not access. This personal-profile proposal therefore borrows its separation of concerns without claiming group-protocol compatibility. The consulted copy identifies commit `6bb0f3a`, dated 1 December 2026.

[Standard.site's documentation](https://standard.site/docs/introduction/) is the reference for a small shared vocabulary with an introduction, individual Lexicon reference pages, permissions, and verification guidance. It is a publishing protocol, not a friendship or access policy. Once the wire contract is settled, Unset should provide those same routes into its own schemas, with valid examples and conformance fixtures.

Both references were consulted on 5 December 2026. The current [Lexicon package guide](../../packages/lexicons/README.md) explains schema generation; this draft supplies the proposed cross-application semantics. No schemas, host policies, runtime behaviour, or network publication change as a result of this document.

## Proposed minimal friendship protocol

This section narrows the proposal to a reusable friendship protocol. Unset's profile, cards, follows, and close-friends UI are consumers, not prerequisites. It is a design candidate, not a published schema or an implementation claim.

### Alternatives and recommendation

| Approach                                                           | Benefit                                                                                   | Why it does or does not fit                                                                                                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interpret reciprocal `app.bsky.graph.follow` records as friendship | Each person already owns their side; existing graph infrastructure can derive mutuals     | Following is a different consent action, and public follows cannot represent private friendship. Never silently promote existing mutual follows to friendship.   |
| Explicit private reciprocal consent                                | Preserves each person's authority and supports request/accept UX with native inbox spaces | Recommended baseline. Requires a small shared lifecycle and reliable sync; does not require a separate group DID.                                                |
| Treat every friendship as an Atmosphere Group                      | Reuses group membership, roles, and leaving                                               | Adds group identity and hosting responsibilities to a two-person relationship; group confirmation does not gate access. Too much coupling for the core protocol. |

The useful mutual-follow idea is the intersection of two independently authored choices. The useful Groups idea is distinct admission and confirmation, plus narrow self-withdrawal. Neither provides the entire friendship lifecycle unchanged.

### Minimal conceptual contract

Use one immutable request identity for each attempt. The names below are provisional concepts, not chosen NSIDs or executable schema definitions.

| Record     | Author and destination                                                             | Essential fields                                                                     |
| ---------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Request    | Alice, in her own repository within Bob's inbox space                              | Bob's DID, creation time; the record address and exact revision identify the attempt |
| Acceptance | Bob, in his own repository within Alice's inbox space                              | Alice's DID, exact request reference, creation time                                  |
| End        | Either participant, delivered into the other's inbox under the sender's authorship | Other participant's DID, request reference, creation time                            |

Alice's request expresses her consent; Bob's matching acceptance expresses his. Only the intended recipient can accept. A pending request gives no friends-content access. The effective relationship is active only while both consents remain valid for that attempt and no valid termination is known. Unknown or unreadable evidence is not proof of acceptance.

Each participant also needs portable, owner-private outgoing state identifying their live requests, accepted attempts, and ended attempts. This is necessary for rebuilding state and retrying delivery, not merely an application cache. The final schema design must choose whether that state is a canonical consent record with inbox delivery references or an index over authoritative authored handshake records. It must avoid maintaining two independently authoritative copies of the same consent. This storage choice is a prerequisite to a wire-format implementation.

### A request from one application to another

1. Alice's app locates Bob's friendship inbox through a specified space type and key. Discovery must not require Bob to have used Unset. Absence means unsupported or not provisioned, not consent.
2. Alice records her outgoing attempt and delivers the request through native space record operations. If delivery fails, the app reports it as unsent or awaiting delivery and retries the same attempt; it must not create a new friendship identity on each retry.
3. Bob's app reads his inbox, verifies authorship and intended recipient, and presents the request. On explicit acceptance it records Bob's consent and delivers the acceptance referencing Alice's exact request.
4. Each app reconciles its owner's relationship view and admits the counterpart to its owner's friends space through native `putMembers`. Neither uses the other person's OAuth grant.
5. A different authorised app can reconstruct its user's state from the same records and inbox. Continuous sync and durable recovery replace reliance on opening a particular app.

The writes above are not a transaction across accounts or spaces. The wire contract must specify canonical-state and delivery ordering, conflict detection, and retry ownership before implementations can claim conformance. A success response must distinguish consent recorded from counterpart delivery and access updates completed.

### Ending and concurrent requests

Either participant ends an attempt locally without waiting for permission from the counterpart. Their service revokes the counterpart's access to their own friends and close-friends spaces, records a durable termination, and delivers that termination to the other side. A closed inbox or remote outage cannot undo the local termination. Remote cleanup is retried and is reported separately from local completion.

An end record is valid only from one of the named participants and only for that attempt. It dominates late acceptance of that attempt. Re-friending uses a new request identity; old acceptance, termination, and close-friends selections cannot be applied to it. Timestamps do not substitute for this identity.

For version one, crossing requests remain separate pending attempts until a person explicitly accepts one. Acceptance must designate one request; clients should withdraw the redundant outgoing request. If concurrent acceptances create two active attempts, effective friendship is the union of valid attempts, and the user-facing end action must terminate every currently known active attempt and prevent in-flight older consent from restoring the relationship. The exact concurrency mechanism is still unresolved; selecting a deterministic ordering or using versioned per-pair consent is required before freezing schemas. This is a concrete interoperability blocker, not behaviour to leave to individual app discretion.

### Content access is an optional integration

A friendship implementation can stop at interoperable relationship state. It need not implement profiles, content spaces, or a policy service.

For content sharing, baseline `memberspace` is the first integration: each authority manages its own grants. This provides portable access lists but cannot guarantee the other authority's stale list has been updated. A protocol participant must not claim immediate cross-host revocation.

For dynamic checking, native `managedspace` can delegate to a relationship evaluator. That evaluator needs a defined, authorised evidence channel; it cannot read another person's private state merely because it implements `checkAccess`. The protocol must define freshness and credential handling and how the user replaces the evaluator. A custom policy is not necessary just to define friendship.

Close friends is an optional owner-private extension tied to one active friendship generation. It grants nothing without the friendship prerequisite and is not automatically restored by a later relationship. The final concurrency design must define a single generation to bind this extension to.

### First implementation proof

Before changing production records, a disposable proof should use two synthetic accounts on Spaces-capable test hosts and two independent clients. Demonstrate discovery, private request delivery, explicit acceptance, unilateral ending without the counterpart's OAuth grant, recovery after failed delivery, stale-message rejection, and reconstruction in the second client. Add crossing requests and close-friends revocation before claiming the design complete. Verify native CRUD, OAuth scopes, notifications, member-list visibility, and credential expiry against the actual host versions.

The initial proof can use baseline member spaces and report eventual remote cleanup. A second proof can evaluate `managedspace` only if stronger access guarantees are needed. This separates the small friendship contract from the operational requirements of content authorisation.
