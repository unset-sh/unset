# Personas on staging

Simulated members use staging the way people would, so bugs, rough edges and gaps show up between test runs. The
project's "Grok tester personas for unset staging" document has the plan, the full cast and the story arcs. The pilot
runs four of them:

- Maya, a ceramicist
- Kenji, a musician who is mostly on his phone
- Amara, who is blind and uses a keyboard and screen reader
- Jordan, a pushy seller who tests limits and safety

## How it fits together

Each persona lives in its own container, one copy of this app with `PERSONAS_PERSONA` set to their id. The container
holds the persona's phone and computer. Each device has its own Chromium profile, cookies, sign-in and virtual passkey
device. The container also holds their account's password and Messages recovery key, and their memory.

The persona's mind is a Grok Bot in the Grok Bot app, one Bot per persona. It reaches its container through an MCP
connector at the container's `/mcp`, sending a bearer token that only that Bot holds. Its routines, such as
"Tuesdays and Saturdays at 9:00", start each visit. `bun src/main.ts bot` prints a persona's Bot instructions and
routines from `src/personas/`.

Grok never sees a password, recovery key or passkey. Sign-in is scripted (`src/sign-in.ts`), the recovery key is
filled from the vault, and `src/redact.ts` strips such values from every page outline. Every Bot on one X account
shares one computer, so each Bot is kept to its own connector by its instructions, not by Grok.

## A visit

1. The Bot calls `about_me`: who they are, the people they know, their goals and their last ten diary entries
   (`src/prompt.ts`).
2. `start_visit` opens the phone or the computer. A Bot that names neither gets the phone for the share of visits that
   the nearest visit window gives it (`src/schedule.ts`). The answer is the page: its accessibility outline, the
   Messages box, focus for keyboard users, and errors the page reported (`src/observe.ts`). Requests to any host
   outside `PERSONAS_ALLOWED_HOSTS` are aborted.
3. The Bot uses the screen as a person does: `see_screen` returns a picture of it, and `tap` touches (phone) or clicks
   (computer) a point on that picture, or presses it long. Each action does one thing and answers with the page after
   it: `tap`, `click`, `fill`, `choose_file`, `press`, `type`, `open`, `back`, `scroll`, `wait`,
   `use_saved_recovery_key` and `look` (`src/tools.ts`, `src/mcp.ts`). A keyboard device belongs to a screen reader
   user: it has no picture and allows only keys, typing, `open`, `back` and `wait`. A screen showing a password or
   recovery key field gives no picture, and a bug noted there no screenshot. `note_bug` files a report with a
   screenshot. A page error becomes a report on its own, up to three a visit.
4. `end_visit` closes the device, keeps its cookies, storage and passkeys, and saves the diary entry, people, handles
   and goals the Bot wrote (`src/memory.ts`). A visit that reaches its window's length or `maxSteps` closes by itself.

Tool calls run one at a time, and a second `start_visit` closes the open visit first.

## Where things are kept

Everything lives under `PERSONAS_STATE_DIR`, a volume only this container mounts:

| Path                              | Holds                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `memory/<id>.json`                | People, handles, goals and the last ten diary entries                              |
| `secrets/<id>.json` (0600)        | Handle, password, recovery key and each device's passkeys; never sent to the model |
| `browser/<id>-<device>.json`      | Each device's cookies, local storage and IndexedDB between visits                  |
| `pictures/<id>/`                  | The persona's pictures, drawn once from two colours                                |
| `bugs/<day>.jsonl`, `bugs/shots/` | One line per report, with the steps before it and a screenshot                     |
| `digests/<day>.md`                | The day's reports grouped by page                                                  |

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

## Phones

A phone is Chromium with the phone's screen size, touch and mobile layout. It shows layout and touch problems, but not
bugs that only Android's or iOS's own browsers have. A real Android emulator can come later.

## Cost

Grok Bot usage comes from the X subscription's weekly pool, not from per-token billing, so this app keeps no budget.
`maxSteps` and the visit window bound each visit.
