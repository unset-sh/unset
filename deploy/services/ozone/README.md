# Ozone

Bluesky's moderation service, next to the local PDS: reports, labels and takedowns for all of unset. Development
only. Community moderators work in unset itself; Ozone is for unset's own moderators.

## Start it

1. Run `deploy/environments/local/new-secrets.sh` for the signing key, admin password and database password.
2. Create the moderation account on the local PDS (`moderation.pds.local.unset.sh`, with an invite code from the
   PDS admin password) and put its DID in the environment's `.env` as `OZONE_SERVER_DID`. That account is also
   Ozone's only admin for now.
3. `docker compose --profile ozone up -d ozone` from the environment folder.

Clients call it directly at `http://ozone:3000` on the `pds` network, with service auth from their PDS
(`com.atproto.server.getServiceAuth`, `aud` the moderation DID).

## What works (checked 2 December 2026, Ozone 0.10.9 on PDS 0.6.0)

- Reports about an account, the moderator's queue, labels on an account.
- Not space records: Ozone's lexicons predate spaces and refuse an `at:space/...` URI as a subject ("Invalid
  at-uri"). Report a community post's author or community account instead, until Ozone supports spaces.
- Takedowns do not reach the PDS yet: the PDS answers "Untrusted issuer" because it has no moderation service
  configured (`PDS_MOD_SERVICE_DID` and `PDS_MOD_SERVICE_URL`). Setting them restarts the PDS.
