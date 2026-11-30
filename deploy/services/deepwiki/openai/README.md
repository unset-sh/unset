# Bounded OpenAI wiki generation

This deployed overlay fixes the pinned DeepWiki image's native OpenAI Responses integration and supplies explicit source files to each wiki page. The approved private Unset wiki completed twelve pages. **External generation is disabled**, with its snapshot, cache and separate ledger retained. Local Ask for the private snapshot has not been indexed or verified.

## Completed private Unset run

The selected source commit is `f561ef3c740d24a423339a6d240d391ede24584f`. Its filtered snapshot contains 552 regular text files, including all five OpenFGA modules, and was checked locally for secrets before SSH transfer. No Git credentials or working tree were copied. The structure request used only the selected inventory and README; pages received their complete designated files. Authoring did not build a FAISS index or run local embedding preparation.

One structure and twelve pages completed in thirteen successful requests, without smoke or retries: 202,453 input tokens and 20,582 output tokens. The separate private ledger reserves **US$4.259840** within the approved US$10 allowance; this is not verified billing. All twelve cached pages contain substantive documentation, with no missing-source requests or error placeholders found.

Independent review checked 490 source links and 372 line citations against the approved snapshot: commit destinations, supplied files, hashes and line ranges matched. Targeted comparisons found no material contradiction in the API, OpenFGA or guarded Drizzle migration explanations. Coverage is selective; these checks do not establish exhaustive correctness of every statement.

Only DeepWiki was recreated to disable external calls. The cache's canonical JSON hash and both private/public ledger hashes were unchanged across disablement; Ollama remained unchanged and DeepWiki became healthy. The private profile and read-only snapshot mount remain configured. See the [private procedure](private-run.md) for the source selection, review and spending boundaries. Do not repeat initialization, reset a ledger or regenerate automatically.

## Completed public trial

The approved first run for the public `https://github.com/AsyncFuncAI/deepwiki-open`
repository and its synthetic smoke test has finished. **External generation is
now disabled** with `DEEPWIKI_OPENAI_ENABLED=no`; the persistent ledger and cached
wiki are retained. The allowance was US$5 of model-token charges. Private
repositories and cloud Ask/Q&A remain outside that completed run. A separately approved private Unset run has a US$10 allowance and its own immutable snapshot identity and ledger; it does not reuse or reset the public ledger.

At 01:25:29 UTC on November 28, 2026, the single concise English wiki task reported
six of six pages complete. The smoke, structure and six pages used eight
successful requests with no retry or blocked attempt: 101,082 input tokens and
7,661 output tokens. The durable ledger reserves US$2.621440; this is not an
invoice or a claim that the full reservation was billed.

Five pages contain substantive documentation. The page **Repository Intake,
Indexing, and Model Configuration** instead requests its eleven linked source
files because they were missing from the retrieved excerpts. Architecture and
deployment pages also state limits on their available source context. This was
a retrieval-coverage limitation, not token-budget exhaustion. Nonempty output
and a completed task do not establish complete or accurate documentation.
No regeneration was performed.

Only DeepWiki was recreated to disable external calls after that public run. Both
services are healthy; the six-page cache and eight completed ledger entries
survived. The disabled adapter refuses before key/provider access. Post-disable
web, wiki and API routes returned HTTP200, and source hashes and private mount
permissions matched the reviewed files. A visual browser/WebSocket check was
unavailable during this final verification.

The model catalogue defaults to Ollama / `qwen3:1.7b`. A cached cloud wiki initially
selects its authoring provider, so select Ollama in Ask. Local model-selection
metadata and pinned model availability were checked, but no new local Ask
inference was performed. Keep external generation disabled; a later run needs
owner review of its scope, retrieved context and spending policy. Do not reset
this ledger or treat unused reservations as permission to regenerate.

## Compatibility and provenance

DeepWiki `9c28366cf43345e570a2440e008942b29dba9a20` ships AdalFlow 1.1.3 and OpenAI Python 2.52.0. Its OpenAI streamer expects Chat Completions chunks while AdalFlow returns Responses events, and drops configured output/reasoning limits. Its unconditional temperature field is also unsupported by GPT-6.2. This overlay uses the installed official OpenAI SDK directly, without installing packages or changing the image.

`upstream/` contains the three unchanged MIT-licensed source files; `patched/` contains their narrow corrections, with `upstream.patch`, Git blob hashes and SHA256 records in `patches.json`. `LICENSE.deepwiki` is retained. The changes affect only native provider `openai`:

- Verify Responses completion and usage before returning text; no incomplete/error text reaches the wiki cache.
- Propagate errors without the upstream context-retry or error-placeholder behavior.
- Generate pages sequentially, without retries; accept 1–13 uniquely identified pages.
- Permit cloud calls only inside the exact selected wiki task or its explicit synthetic smoke path. Cloud Ask remains denied. Local Ollama behavior is unchanged.
- Use the selected tree and README for structure, then the full contents of each page's explicit source files. Authoring bypasses FAISS and Ollama embedding preparation; local Ask indexing is separate.
- Verify all designated page files before page generation, fail on missing/oversized/changed files, and resolve validated source line citations to the approved commit. These checks do not prove the model's semantic accuracy.

Sources: [pinned streamer](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/chat/_stream.py), [task generator](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/wiki/tasks.py), [research flow](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/research.py), [GPT-6.2 parameters](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.2-astra).

## Enforced allowance

The model is fixed to `gpt-6.2-sol`, Standard processing, low reasoning, at most 32,768 input tokens and 16,384 generated tokens per request, including reasoning. Before generation the official input-count endpoint measures the exact same model, input and reasoning configuration. It is [free](https://help.openai.com/en/articles/4936856-understanding-and-counting-tokens). An oversized input is rejected before generation.

A persistent SQLite ledger reserves US$0.327680 for every attempt, including the smoke test. This assumes every input token costs US$5/million (the higher 12-hour cache-write rate) plus US$10/million output. Fifteen attempts reserve at most US$4.9152. The reservation is never refunded, even if the response costs less. One smoke plus one structure plus thirteen pages fits that maximum. The concise/comprehensive prompt is not relied on as a page limit; the parsed structure is checked before page requests.

The ledger uses a separate exclusive process lock and durable transactions. It is initialized exactly once, is never recreated automatically, and survives container restarts. A pending record after a crash, incomplete/failed response, uncertain usage, wrong model/tier, or interrupted request blocks the run. There is no automatic retry, refund, reset, model fallback or new-run budget. Output usage is verified before marking an attempt complete. The owner must review any blocked run; deleting the ledger would defeat the allowance and is not a recovery procedure.

Prices were checked November 28, 2026; the adapter refuses new calls after 00:00 UTC November 29 until reviewed. This bounds this application's model-token usage under the verified rate card, not unrelated account spending, taxes, or unannounced provider price changes. No tools, background processing, regional endpoint, Fast/Ultrafast tier or other billed feature is requested. [Model/rates](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [cache rates](https://developers.openai.com/api/docs/guides/prompt-caching), [official spending-controller method](https://developers.openai.com/cookbook/articles/per_run_spending_controller_responses_api).

## Preparation and activation procedure

The following records the public run's reviewed activation procedure; this instance has
already completed it and must remain disabled. Use [the separate private procedure](private-run.md) for the newly approved scope. Do not repeat initialization or
smoke against a new ledger. Use the existing CT631 service directory and project only. Keep `compose.no-publish.yaml` and `compose.cpu-homelab.yaml`; never include the GPU overlay for this run. Do not change Ollama, its models, embeddings, existing repository index or cache during provider setup.

The operator supplies two absolute host paths through the existing nonsecret Compose settings mechanism:

- `DEEPWIKI_OPENAI_KEY_FILE`: the existing owner-provisioned key file, root-owned 0600 under a 0700 directory. Never place the key itself in settings, argv, logs, source control, browser input or generated configuration output. The file is mounted only on `openai-broker`, at the same path `/run/deepwiki-openai-key/api-key`. The indexing container has no key mount. The broker exposes one `POST /generate` call and reads the file only for that call. It is not exported to Node or Docker environment variables.
- `DEEPWIKI_OPENAI_LEDGER_DIR`: a dedicated existing persistent root-owned 0700 directory for this single run. It must not be `/tmp`, a container layer or tmpfs. Preserve it through rollback/recreation.

The overlay mounts the key file read-only beneath a private 0700 tmpfs directory on `openai-broker` only, separately from the persistent ledger directory. The indexing container mounts that ledger read-only so it can still read the approval record. The overlay does not change the upstream `.env` or put the key there. Set `DEEPWIKI_OPENAI_ENABLED=no` while configuring and validating. Apply `openai/compose.yaml` after the no-publication and CPU files.

Before enabling calls:

1. Verify the pinned image and each source hash against `patches.json` and `validation.json`; review the full patch.
2. Render Compose with nonsecret path settings only. Confirm no published ports, no GPU devices, local Ollama embeddings, read-only code/key mounts and the persistent private ledger bind.
3. Run the offline test suite inside the pinned image: `python /opt/deepwiki-openai/verify-offline.py`. It clears its own environment, disables dotenv, uses synthetic keys/HTTP mocks, denies sockets and reads no owner key.
4. With external generation still disabled, run the initializer in the broker container, which holds the key file: `docker compose exec openai-broker python -m api.clients.bounded_openai initialize` once. Use the module entry point: direct script execution puts `api/clients/` first on the import path and shadows the installed Anthropic package. Existing state is refused; do not repeat with a different path to recover a failed run. The same module command with `status` prints only counts and reserved micro-USD. Do not run it in the indexing container; that container cannot write the ledger or read the key.
5. After operator review, explicitly set `DEEPWIKI_OPENAI_ENABLED=yes` and recreate only DeepWiki with the reviewed overlays. The single `smoke` command uses the same ledger and prints only pass/fail metadata. The operator coordinates this paid step; the files do not execute it automatically.
6. Select OpenAI/GPT-6.2 Sol for the approved public wiki. Completion requires successful status and a saved cache; inspect page content for usable source coverage as well as nonempty output. Keep Ask on Ollama. Inspect nonsecret ledger status after the run, then disable external calls again without deleting the ledger.

If smoke or generation fails, stop and inspect sanitized status. Do not switch providers, raise limits, delete state, or resubmit automatically. Rollback removes this overlay and recreates only DeepWiki; retain the private ledger and key for owner review. Existing local index/model volumes remain in place.
