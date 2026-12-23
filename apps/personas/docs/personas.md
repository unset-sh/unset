# Personas on staging

Simulated members use staging the way people would, so bugs, rough edges and gaps show up between test runs. The
project's "Grok tester personas for unset staging" document has the plan, the full cast and the story arcs. The pilot
runs four of them:

- Maya, a ceramicist
- Kenji, a musician who is mostly on his phone
- Amara, who is blind and uses a keyboard and screen reader
- Jordan, a pushy seller who tests limits and safety

They know of each other and may befriend each other. They may also meet anyone else on staging the way a person meets
strangers: following, befriending and replying where it feels natural, and letting people be when they ignore, decline
or block them.

## How it fits together

Each persona lives in its own container, one copy of this app with `PERSONAS_PERSONA` set to their id. The container
holds the persona's phone and computer. Each device has its own Chromium profile, cookies, sign-in and virtual passkey
device. The container also holds their account's password and Messages recovery key, and their memory.

The persona's mind is a Grok Bot in the Grok Bot app, one Bot per persona. It reaches its container through an MCP
connector at the container's `/mcp`, sending a bearer token that only that Bot holds. Its routines, such as
"Tuesdays and Saturdays at 9:00", start each visit. `bun src/main.ts bot` prints a persona's Bot instructions and
routines from `src/personas/`.

Grok never sees a password, recovery key or passkey. Sign-in is scripted (`src/sign-in.ts`), the recovery key is
filled from the vault, only on a page or frame whose origin is exactly the Messages site's (`PERSONAS_CHAT_ORIGIN`), and
saved from nowhere else, and `src/redact.ts` strips such values from every page outline. Every Bot on one X account
shares one computer, so each Bot is kept to its own connector by its instructions, not by Grok.

## A visit

1. The Bot calls `about_me`: who they are, the people they know, what they have been meaning to do, their open
   questions, the parts of unset they have already been to, and their last ten diary entries (`src/prompt.ts`). It
   asks them to act on free will and curiosity rather than a script, so a page missing from that list reads as new.
2. `start_visit` opens the phone or the computer and draws a mood and an impulse for the visit. A Bot that names neither gets the phone for the share of visits that
   the nearest visit window gives it (`src/schedule.ts`). The answer is the page: its accessibility outline, the
   Messages box, focus for keyboard users, and errors the page reported (`src/observe.ts`). Requests to any host
   outside `PERSONAS_ALLOWED_HOSTS` are aborted, and Chromium finds no address for such a host, so WebSockets and workers
   do not reach one either. Nothing here covers WebRTC.
3. The Bot uses the screen as a person does: `see_screen` returns a picture of it, and `tap` touches (phone) or clicks
   (computer) a point on that picture, or presses it long. Each action does one thing and answers with the page after
   it: `tap`, `click`, `fill`, `choose_file`, `press`, `type`, `open`, `back`, `scroll`, `wait`,
   `use_saved_recovery_key` and `look` (`src/tools.ts`, `src/mcp.ts`). A keyboard device belongs to a screen reader
   user: it has no picture and allows only keys, typing, `open`, `back` and `wait`. A screen showing a password or
   recovery key field gives no picture, and a bug noted there no screenshot. `note_bug` files a report with a
   screenshot. A page error becomes a report on its own, up to three a visit. `share_thought` writes down a feature
   request, something missing, a pain point, a confusion, a question, an idea or something they liked; a question
   also joins their open questions. A visit, or the time between two, holds at most twelve thoughts.
4. `end_visit` closes the device, keeps its cookies, storage and passkeys, and saves the diary entry, people, handles
   goals and open questions the Bot wrote, and the pages it saw (`src/memory.ts`). A visit that reaches its window's length or `maxSteps` closes by itself.

Tool calls run one at a time, and a second `start_visit` closes the open visit first.

## Where things are kept

Everything lives under `PERSONAS_STATE_DIR`, a volume only this container mounts:

| Path                              | Holds                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `memory/<id>.json`                | People, handles, goals, open questions, places seen and the last ten diary entries |
| `secrets/<id>.json` (0600)        | Handle, password, recovery key and each device's passkeys; never sent to the model |
| `browser/<id>-<device>.json`      | Each device's cookies, local storage and IndexedDB between visits                  |
| `pictures/<id>/`                  | The persona's pictures, drawn once from two colours                                |
| `bugs/<day>.jsonl`, `bugs/shots/` | One line per report, with the steps before it and a screenshot                     |
| `thoughts/<day>.jsonl`            | One line per thought: its kind, page and words                                     |
| `digests/<day>.md`                | The day's reports grouped by page, then thoughts grouped by kind                   |

## Running it

```sh
bun src/main.ts enroll            # the persona's account on staging's PDS (needs PDS_ADMIN_PASSWORD_FILE)
bun src/main.ts bot               # the Grok Bot's instructions and routines
bun src/main.ts                   # serve /mcp and /health on LISTEN_PORT
bun src/main.ts digest 2026-12-15 # rewrite a day's digest
```

Configuration is listed in [docs/env/personas.md](../../../docs/env/personas.md). Staging's PDS sends no mail, so a
new account meets unset's confirmed-email gate. Confirm the persona accounts' emails on the PDS the way
`apps/web/e2e/members.ts` does for the browser stack.

## Running on staging

The image is `apps/personas/Dockerfile`, built by `.github/workflows/image-staging-personas.yml` on every staging push. It
starts from the official Bun image (by digest, as every app image does) and adds the Chromium build that Playwright
pins for the locked `@playwright/test`, plus that build's system libraries from `playwright install-deps`. Staging runs
four services from it, one per persona (`deploy/environments/staging/unset.override.yaml`;
the rest is in the [staging guide](../../../deploy/environments/staging/README.md#testers-personas)). The deploy workflow
takes its digest as `PERSONAS_IMAGE_DIGEST`, like the other images.

| Persona | Public name                      | Token file in `STAGING_SECRETS_DIR` | Volume                  |
| ------- | -------------------------------- | ----------------------------------- | ----------------------- |
| maya    | `tester-maya.staging.unset.ac`   | `personas-maya-mcp-token`           | `personas-maya-state`   |
| kenji   | `tester-kenji.staging.unset.ac`  | `personas-kenji-mcp-token`          | `personas-kenji-state`  |
| amara   | `tester-amara.staging.unset.ac`  | `personas-amara-mcp-token`          | `personas-amara-state`  |
| jordan  | `tester-jordan.staging.unset.ac` | `personas-jordan-mcp-token`         | `personas-jordan-state` |

Each Grok Bot's connector is `https://tester-<id>.staging.unset.ac/mcp` with that persona's token as the bearer token.
Each token file holds at least 32 random bytes as text, a different one per persona, readable by UID 65532. Agents may
create them on staging (root `AGENTS.md`, staging secrets), and Alex pastes each token into the matching Bot's
connector. No token is ever written into chat, a commit or a log. Traefik answers only `/mcp` and
`/health` on these names and refuses every other path. The names sit under `*.staging.unset.ac`, so DNS, Pangolin's
passthrough and the certificate are the ones the PDS, Ozone and the group host already use.

**Enroll** a persona once, with its tester stopped, using the Compose project Coolify deployed (`unset-staging`), so the
one-shot writes into the same `personas-<id>-state` volume the tester mounts:

```sh
docker compose -p unset-staging -f <Coolify's docker-compose.yaml> --profile personas-enroll run --rm --no-deps personas-maya-enroll
```

It mounts `pds-admin-password`, which stays readable by its owner alone; let UID 65532 read it only while the
enrollments run, then restore the owner-only mode. It joins only the `pds`
network, calls the PDS's admin XRPC at `PERSONAS_PDS_ADMIN_ORIGIN` (default `http://pds:2583`) with handles under
`PERSONAS_HANDLE_DOMAIN` (default `.staging.unset.name`), and writes the account's password to the persona's volume. The long-running services never see that secret.

**Limits.** Traefik counts requests per tester name, 120 a minute with 60 at once (`personas-per-host`). The
`personas-allowlist` middleware is defined for every tester router and starts as "any address" (`0.0.0.0/0`, `::/0`),
because xAI has not given us Grok Bot's egress ranges. To switch it on once they are known, replace those two entries in
`deploy/environments/staging/traefik/personas.yaml` with the published ranges and check on the VM that Traefik sees the
caller's address: Pangolin passes TLS through to `pdssecure`, which trusts no forwarded header, so the peer may be the
connector until the passthrough carries the caller's address (for example PROXY protocol from the connector, trusted in
`compose.yaml`). Without that, an allow-list of Grok's ranges would refuse every request. Do not leave the list empty:
Traefik rejects an empty `sourceRange` and takes the routers down with it.

The per-name limit runs before the token check, so someone without a token can use up a tester's minute and keep its
Bot out until the next one. They cannot run a visit or spend Grok's budget, because only the Bot's own calls reach Grok.

**Egress (accepted risk).** `personas-egress` is a plain Docker bridge like the other `*-egress` networks, so the
container itself can reach any address, including the VM's gateway. The only limit to staging's own sites is the
browsers' host allow-list in `src/guard.ts`, which aborts every other request inside Chromium. Code that
breaks out of a page, or a bug in that guard, would therefore reach the internet and the host. We accept that for the
staging pilot: the containers hold no secret but each tester's own staging account, run as UID 65532 with no capabilities, a read-only
root and no data, app or PDS network. Closing it means a host firewall rule that lets `10.250.38.80/28` reach only the
Pangolin edge and Docker's DNS, or an allow-listing forward proxy for Chromium. Either should land before testers run
anywhere but staging.

**Chromium runs without its own sandbox (open risk).** Playwright adds `--no-sandbox` unless `chromiumSandbox` is set
(`playwright-core` 1.64.1, `types/types.d.ts`), and `src/main.ts` does not set it. The container is then the only wall
around a page: what breaks out of Chromium's page process runs as UID 65532 beside this tester's volume (its account's
password, recovery key and passkeys), its connector token and the egress above. It gets no other tester's volume or
token, and no capability on the host.

The sandbox needs new user namespaces. Docker's default seccomp profile refuses them to a container without
capabilities: under the limits in `unset.override.yaml` (UID 65532, `cap_drop: ALL`, `no-new-privileges`), `unshare
--user` answers "Operation not permitted" (Docker's `builtin` profile, 2026-12-23), and `no-new-privileges` rules out
Chromium's setuid helper. Turning it on takes a seccomp profile of our own that also allows `clone`, `setns` and `unshare`,
as [Playwright's Docker page](https://playwright.dev/docs/docker) describes, and a host that lets unprivileged
processes make user namespaces. That opens more of the host's kernel to the container, so it is a decision of its own
and not made here.

**Not yet checked on the VM:** that the testers' containers reach `staging.unset.sh` and the other staging hosts through
the public path, and that Chromium runs under the container's limits for a full visit. Their networks, 10.250.38.96/28
and 10.250.38.80/28, were checked free against the VM's Docker networks on 2026-12-14 (10.250.38.64/28 is the backup
store's).

## Phones

A phone is Chromium with the phone's screen size, touch and mobile layout. It shows layout and touch problems, but not
bugs that only Android's or iOS's own browsers have. A real Android emulator can come later.

## Cost

Grok Bot usage comes from the X subscription's weekly pool, not from per-token billing, so this app keeps no budget.
`maxSteps` and the visit window bound each visit. Each tester has five to seven short windows a day and skips a
share of them, about 20 visits a day across the four, so watch the pool in the first week.
