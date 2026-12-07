# Run an explicit documentation plan

This controller runs a repository-owned page plan in an isolated DeepWiki worker and publishes the
complete result to the existing private wiki. The [documentation specialist and MCP guide](../../../../.agents/tools/deepwiki/README.md)
explain how to select source documents, start an authorized run and improve the plan from output reviews.
The [plan](../../../../.agents/deepwiki/wiki.json) owns page titles, purposes, hierarchy and source selections.

## Ownership and data flow

The documentation engineer owns the plan and assigned human documentation. Agent tooling owns the MCP
adapter and this controller; platform engineering owns its homelab installation. The source snapshot
contains committed files only. Its selector, secret scan, per-page checks and full identity are reviewed
before a tool call uploads it to the private host or a worker sends selected page context to OpenAI.

```mermaid
flowchart TD
    A[Committed source and page plan] --> B[Local preparation and review]
    B --> C[Explicitly budgeted start]
    C --> D[SSH controller on CT631]
    D --> E[Isolated generation worker]
    E --> F[Private result and spending ledger]
    F --> G[Validate and publish completed cache]
    G --> H[Review documentation and selected inputs]
    H --> A
```

Arrows represent data and workflow steps. The serving DeepWiki and Ollama containers keep their existing
configuration. A generation worker has no GPU, Docker socket, published port, repository credentials or
live checkout. It mounts only the reviewed code, immutable run inputs, its output/ledger directory and the
existing OpenAI key file. The key remains on the host and is never part of an MCP response or upload bundle.

## Files and deployment

The pinned DeepWiki image remains
`ghcr.io/asyncfuncai/deepwiki-open:sha-9c28366@sha256:d16868c1c4dc17b471128afc2275318a6a806c73fc204927d75c51ee67c03582`.
The worker uses that image's `/opt/venv/bin/python` and existing OpenAI SDK. It uses the bounded provider and
source/citation functions from the sibling `openai/` directory in its own process. The historical serving
overlay, allowances and pricing window are unchanged.

| Location                                            | Responsibility                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `.agents/deepwiki/wiki.json`                        | Committed page plan and documentation priorities                                               |
| `.agents/tools/deepwiki/`                           | Local preparation, fixed SSH client and MCP definitions                                        |
| `generation/plan.py`                                | Strict plan and complete source-context validation                                             |
| `generation/controller.py`                          | Fixed start/status/cancel/result operations, isolated worker lifecycle and publication         |
| `generation/worker.py`                              | Sequential page generation, durable progress, retained page results and final cache validation |
| `generation/pricing.json`                           | Reviewed model rates, request limits and review expiry                                         |
| `/opt/unset-agent-services/deepwiki/generation/`    | Installed controller/worker on CT631                                                           |
| `/srv/deepwiki-generation/runs/wiki-<prepared-id>/` | A private immutable run identity, source inputs, output and ledger                             |

An installation syncs only reviewed generation code and its nonsecret pricing record to the existing stack
directory. Verify the sibling source helpers against their committed hashes, the pinned image and its
Python path, existing private network/cache volume, root ownership and private run-directory permissions.
Run the isolated tests before activating the MCP entry. Installing this controller does not start a paid
run or recreate the existing services.

The controller launches one worker at a time with a read-only root filesystem, immutable input mounts,
one CPU, a memory/PID limit and the existing private network. Outbound provider access uses the existing
network; this is not an egress firewall. Completed caches use a new commit/plan-specific identity and an
atomic exclusive publication. Existing cache files are never overwritten to make a run succeed.

## Review and recovery

A prepared identity binds the raw manifest and page plan. Starting it again returns its existing run or
refuses an inconsistent request; it cannot create a second allowance. Generation is sequential with one
attempt per page and no automatic retry or provider fallback. A fresh ledger reserves the maximum reviewed
token charge before each request; interrupted or uncertain requests keep their reservation.

Each successful page is retained privately as it finishes. The result operation can return those pages
for review after a failure or cancellation, with the incomplete run state made explicit. Only a complete
cache containing exactly the planned pages and verified source links is published to the serving wiki.
The specialist uses the retained evidence to correct the plan or pointed documents, prepares a new committed
revision and obtains any additional spending/source authority needed for that task.

A cancelled, interrupted or failed run is retained; do not delete its ledger or restart it to recover unused
budget. Inspect its sanitized status and completed pages. An unknown run, invalid snapshot, changed source,
insufficient budget, expired pricing review or mismatched Docker identity is rejected. Publication failure
does not authorize regeneration. The main serving instance and its previous wikis remain available.

This version generates the complete explicit plan. It does not reuse unchanged pages across runs or train
a model. Durable improvements are the committed page/source selections and documentation guidance.

## Verify the implementation

Run from the repository root with Python 3.9 or newer and the installed MCP SDK runtime:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deploy/services/deepwiki/generation -p 'test_*.py'
PYTHONDONTWRITEBYTECODE=1 python3 .agents/tools/deepwiki/test_prepare.py
node --test .agents/tools/deepwiki/project-mcp.test.mjs
python3 .agents/tools/export-clients.py --check
```

Synthetic provider and fake-Docker tests do not spend API credits. The deployment check also runs the
worker tests inside the exact pinned image with networking disabled and no key, live source or serving
cache mount. Live MCP discovery and rejected unknown-run checks establish the private connection without
starting generation. The [verification record](../../../../.agents/tools/verification.json) records which
checks actually ran; paid generation is a separate observed outcome.

The upstream fork's [planning prompt](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/services/wiki/prompts.py)
requests 8–12 comprehensive pages. This worker bypasses that planning step. Cognition's hosted
[`.devin/wiki.json` contract](https://docs.devin.ai/work-with-devin/deepwiki) is a different product; this adapter
implements the repository plan above rather than claiming upstream support for an unrecognized file.
