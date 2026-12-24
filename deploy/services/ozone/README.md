# Ozone

Bluesky's moderation service, next to the PDS: reports, labels and takedowns for all of unset. Community moderators
work in unset itself; Ozone is for unset's own moderators. This file runs it in the chat browser stack; staging extends it
with a `did:web` identity and no development mode ([staging guide](../../environments/staging/README.md#moderation-ozone)).

## Start it

1. Run `deploy/environments/chatbrowser/new-secrets.sh` for the signing key, admin password and database password.
2. Create the moderation account on the local PDS (`moderation.pds.local.unset.sh`, with an invite code from the
   PDS admin password) and put its DID in the environment's `.env` as `OZONE_SERVER_DID`. That account is also
   Ozone's only admin for now.
3. Publish Ozone as a labeler in that account's DID document: add `#atproto_label` (the public key of
   `secrets/ozone-signing-key`) and an `#atproto_labeler` service, in a PLC operation signed with the PDS's rotation
   key. The PDS checks Ozone's requests against that key.
4. `docker compose --profile ozone up -d ozone` from the environment folder, then restart `pds` so it picks up
   `PDS_MOD_SERVICE_DID` and `PDS_MOD_SERVICE_URL` (set from `OZONE_SERVER_DID` in `compose.yaml`).

Clients call it directly at `http://ozone:3000` on the `pds` network, with service auth from their PDS
(`com.atproto.server.getServiceAuth`, `aud` the moderation DID). Members' reports (`POST /reports` in the API) go
through their PDS, which forwards them to the labeler address in the DID document, `https://ozone.local.unset.sh`:
`edge` routes that name to Ozone, with a certificate that names it. A `secrets/edge.crt` made before that name
was added lacks it; delete the file, run `new-secrets.sh` again and restart `edge`, or the PDS answers reports
with an upstream failure.

The API checks every picture against it (apps/api libs/ozone): set `OZONE_URL=http://ozone:3000` and
`OZONE_DID` to `OZONE_SERVER_DID`. It reads labels with the public `com.atproto.label.queryLabels`, so it needs no
login; a takedown, hide or adult label on a picture's record or its account hides the picture within five minutes.
Without Ozone, pictures are unchecked only on loopback and `.test` origins, or where `PICTURE_CHECK=skip` says every
account is a test account; anywhere else uploads stay off. The API refuses that setting beside `OZONE_URL`, so staging checks.

## Reports in unset's own name

A signed-out visitor's report (`POST /visitor-reports`) and unset's automatic checks file with Ozone as unset itself:
the API signs atproto service auth with its did:web key (`SERVICE_SIGNING_KEY`, `aud` the moderation DID) and calls
`com.atproto.moderation.createReport` at `OZONE_URL` directly (apps/api libs/ozone/service-report.ts). Ozone
checks the token against the `#atproto` key in `https://<web host>/.well-known/did.json`, so it must reach the web
origin. It takes a report only from an issuer whose document also names a handle and a PDS, and answers 500 otherwise. The
handle is the web host itself, which `/.well-known/atproto-did` there leads back to the DID; the PDS is `SIGN_UP_SERVER`,
or the web origin without one. Ozone keeps a document for an hour, at most a day (`OZONE_DID_CACHE_STALE_TTL`,
`OZONE_DID_CACHE_MAX_TTL`), so restart it once after the document changed, or the next reports wait. `bun run
check:reports` runs this Ozone and files with it. Automatic reports carry `modTool.meta.isAutomated`, which Ozone keeps on the report, and `sentAgain`
when an earlier try had no answer: the same report may be there twice.

## Child-safety reports go first

Members and visitors can pick a child-safety reason, sent as `tools.ozone.report.defs#reasonChildSafetyOther`; the
picture check sends `#reasonChildSafetyCSAM`. Ozone puts a report at the top of the queue by its type's priority
level, two instance settings an Ozone admin sets once (Settings in the Ozone UI, or
`tools.ozone.setting.upsertOption` with `scope: instance` and `managerRole: tools.ozone.team.defs#roleAdmin`):

- `tools.ozone.setting.priorityLevels`:
  `{"urgent": {"name": "Urgent", "score": 100, "targetResolutionMinutes": 60}, "normal": {"name": "Normal", "score": 10, "targetResolutionMinutes": 1440}}`
- `tools.ozone.setting.reportPriorityLevels`: every `tools.ozone.report.defs#reasonChildSafety*` type mapped to
  `"urgent"` (`CSAM`, `Groom`, `Harassment`, `Privacy`, `Other`).

Sort the queue by priority score to see them first.

## What works (checked 2 December 2026, Ozone 0.10.9 on PDS 0.6.0)

- Reports about an account, the moderator's queue, labels on an account.
- Not space records: Ozone's lexicons predate spaces and refuse an `at:space/...` URI as a subject ("Invalid
  at-uri"). Report a community post's author or community account instead, until Ozone supports spaces.
- Account takedowns and their reversal reach the PDS: a taken-down account cannot sign in and its repo answers
  `RepoTakendown`. The first request after the labeler key is added can fail with "missing or bad key in did doc"
  while the PDS's DID cache still holds the old document; it refreshes on that failure.
