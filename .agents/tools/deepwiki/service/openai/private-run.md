# Generate the approved private Unset wiki

The approved private `unset-sh/unset` wiki completed twelve pages from source commit `f561ef3c740d24a423339a6d240d391ede24584f`. **External generation is now disabled.** The owner approved selected source code being sent to OpenAI with a US$10 model-token allowance. The thirteen successful structure/page requests reserve US$4.259840; this is not an invoice. No synthetic smoke or model retry was needed. The completed public self-wiki and its eight-call ledger remain unchanged.

The deployed snapshot contains 552 files totalling 2,314,164 bytes; 2,266 Git entries were excluded. Its manifest SHA256 is `3d704a112cb9bee22a046f1f91eba6f9d12f077da250d3838b5200a6454cfcb1`. The local offline secret scan found no secrets; nine credential-URL patterns were reviewed as rejection-test fixtures or documented placeholders. The large brand contract and icon JSON remain in the snapshot but were explicitly marked ineligible for page context, rather than truncated. All selected file hashes were checked before and after transfer.

The following procedure records how this run was prepared and bounded. It is not authorization to initialize another ledger, rerun generation or broaden source access. Preserve the reviewed snapshot, private ledger and cache. The private ledger is `/srv/deepwiki-openai-private-f561ef3c740d-3d704a112cb9`; the existing public ledger is separate.

All twelve saved pages contain documentation rather than missing-source requests or error placeholders. Independent review verified 490 source links and 372 line citations against the approved commit, supplied page files and actual line ranges. Targeted API, OpenFGA and Drizzle explanations matched their source evidence; this is selective review, not proof of every generated claim.

## What leaves the host

Structure generation receives the selected file inventory and root README. Each page receives only its listed source files, in full, with numbered lines. These are sent to the fixed OpenAI Responses endpoint using `gpt-6.2-sol`. The free input-count request receives the same prompt before a paid generation request. Source code is therefore disclosed during counting too; a count is not a privacy-free preflight.

No Git token, working tree, `.git` directory, environment file, agent runtime/state, dependency directory, compiled output or copied UI gallery is included. The snapshot is read-only data; its files, scripts and package hooks are never executed. The existing VM-only OpenAI key is read only by the broker's bounded adapter, never exported to the environment, browser, logs or command arguments.

The SSH-only, no-published-port boundary remains required. Traefik guards the tunnel (`../traefik.yaml`); DeepWiki's own HTTP API is still not an authenticated service. The optional GPU overlay stays inactive. Authoring builds no FAISS database and runs no Ollama embedding preparation. Existing public indexes and local model volumes remain intact. **Local Ask/search for this private snapshot is not prepared or verified**; that would require a separate local indexing step. Cloud Ask is denied.

## Why explicit file context

The completed public wiki's second page asked for eleven designated files that were absent from its retrieved excerpts. The pinned task generator passed file links to a global semantic retrieval query, not the designated file contents. Nonempty retrieved context did not guarantee page coverage. See the pinned [page generator](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/wiki/tasks.py), [research flow](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/research.py) and [page prompt](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/wiki/prompts.py).

The prepared correction reads every designated file directly. The structure inventory reports each file's exact numbered-context byte size and whether it can fit a page. Planning instructions require 1–40 files per page, at most 13 pages and a combined 96,000-byte context limit, with an 80,000-byte planning target for token headroom. Files individually too large are marked ineligible. All pages are preflighted after structure generation and before the first paid page request, followed by the exact 32,768-token input guard for each request. Files are not silently truncated or omitted. Missing, excluded, changed, linked, binary or oversized files fail the task. A structure that groups too much source must be reviewed and split; there is no automatic paid retry.

Source citations must use a supplied path and a valid supplied line range, with an empty link destination. The verified postprocessor resolves them to `https://github.com/unset-sh/unset/blob/<approved-commit>/<path>#L…`. It supports Svelte parameter paths. This verifies provenance and range, not whether a sentence correctly interprets those lines. Review the finished pages for unsupported claims or requests for more source.

## Prepare one immutable snapshot

Wait for the final product commit that includes the approved application and instruction updates. Use its full SHA, not a branch name or an uncommitted working tree. Run the repository-owned exporter locally, with a new private output directory outside the checkout:

```sh
python3 .agents/tools/deepwiki/service/openai/snapshot.py \
  /absolute/path/to/product FULL_COMMITTED_SHA /private/new-snapshot-directory
```

The exporter reads Git tree entries and blob bytes only. It verifies Git blob hashes, copies regular UTF-8 source files as mode 0400, and writes a SHA256 manifest and a strict approval record. Symlinks, submodules, binary/LFS/oversized files and excluded paths are recorded as omissions rather than followed. `snapshot.py` is the authoritative selector: it includes product apps, packages, product docs and selected deployment definitions, including `packages/authz/model/fga.mod`, its `.fga` modules and Docker ignore rules. It excludes the agent-tool services, agent vendor/runtime/state, gallery/site/assets, copied web UI components and dependency/build trees.

Before transfer, review the complete selected and excluded inventory for useful coverage and unintended data. **Path filtering does not detect credentials embedded in otherwise ordinary tracked text.** Run the installed local secret scanner against `files/`, keep raw findings private, and review sanitized locations and relevant matches locally. A clean scanner result alone is not proof of absence. Stop if any unapproved secret, personal data or unrelated private material is present. Correct the selection/source and export a fresh snapshot; do not edit a hashed snapshot in place.

After that review, transfer only `files/`, `snapshot-manifest.json` and `approval.json` through the approved SSH connection to CT631. Do not transfer repository credentials or execute snapshot files. Verify all SHA256 values after transfer. Keep the snapshot parent root-owned 0700 and files 0400. Its unique container path combines the full source commit and manifest digest, avoiding the pinned application's basename-based index reuse. Use a distinct wiki cache identity with the same commit/digest; do not overwrite the public cache.

## Keep spending state separate

Create a **new persistent root-owned 0700 ledger directory** for this approved private run. Copy its reviewed `approval.json` and `snapshot-manifest.json` there as root-owned 0400 files. Never point the private overlay at the public ledger directory. The approval fixes the repository, commit, manifest hash, container source path, run ID, US$10 allowance and maximum15 attempts. Any mismatch, permissive file mode or missing approval prevents startup.

The implementation deliberately keeps the smaller 15-attempt limit: one synthetic smoke, one structure and at most 13 pages reserve at most **US$4.9152**, within the approved US$10. Each attempt reserves US$0.327680 before generation. The allowance is not a target to spend. No automatic retry, refund, reset or extra run is permitted. Uncertain/interrupted responses block the ledger across restarts. Prices and the expiry guard remain as described in the [adapter guide](README.md#enforced-allowance).

The private run ID includes the complete commit and manifest digest. Opening the old public ledger under this profile is rejected; initialization cannot overwrite any ledger. Preserve both ledgers through rollback and disablement. A missing or blocked ledger is not permission to create a replacement.

## Configure, review, then start

1. Keep `DEEPWIKI_OPENAI_ENABLED=no`. Retain the existing base, no-publication and CPU-only Compose files, then apply `openai/compose.yaml` and `openai/compose.private.yaml` in that order. Use nonsecret path settings only: the existing owner key file, the new private ledger directory, `DEEPWIKI_PRIVATE_SNAPSHOT_DIR` pointing at the reviewed `files/`, and `DEEPWIKI_PRIVATE_SOURCE_ROOT` exactly matching `approval.json`.
2. Validate merged Compose without printing secret settings. Confirm the exact pinned image, no ports/GPU/Docker socket, unchanged local Ollama configuration, read-only source and code mounts, and the key file mounted only on `openai-broker`. The ledger is a persistent host bind, not tmpfs. The indexing container mounts that ledger read-only.
3. Run `verify-offline.py` in an isolated disposable copy of the pinned image, with network disabled and no key, snapshot or live ledger mounts. Tests use synthetic source and HTTP mocks. They cover the SDK path, old failure modes, explicit context, source/citation boundaries, budget isolation and restart refusal.
4. Verify the mounted snapshot's complete inventory and hashes before any enabled request. Initialize the new ledger exactly once with external calls disabled by running `python -m api.clients.bounded_openai initialize` inside `openai-broker`. Inspect nonsecret status with the same module command and `status`. Do not execute the file directly: its directory contains an `anthropic.py` that shadows the installed package. The observed setup stopped at that import before any ledger write or request; the corrected module entry point resumed the same approved directory without resetting state. Keep the old ledger unchanged. The indexing container does not receive the key file.
5. Only after the operator reviews the exact source SHA, snapshot inventory/secret review, mounts and ledger identity, enable the private profile and start the selected task. Use `type=local`, the exact approved container `source_root`, no token, a distinct commit/digest cache name and the fixed OpenAI model. The adapter rejects other source paths or cloud Ask. Any smoke uses this same new ledger and allowance.
6. On failure, stop and inspect sanitized metadata; do not retry, broaden source access or replace the ledger automatically. On completion, review page content and citation coverage, preserve the cache and ledger, then disable external calls again. Rollback removes only this provider overlay and retains the snapshot and spending records for review.

The implementation follows the installed OWASP input-validation and workflow controls: ASVS 2.2.1–2.2.3 for exact source/policy allowlists and ranges; ASVS 2.3.1,2.3.2,2.3.4 for ordered, bounded requests and exclusive durable reservations. Repository contents and model output remain untrusted data; no tools or source execution are provided to the model.
