# Docs index

A local, searchable index of the documentation this repository follows, for agents and for the Jev
doc checks. It uses [docs-mcp-server](https://github.com/arabold/docs-mcp-server/tree/v3.5.0) `3.5.0`
(MIT) unchanged. That tool already does the work: it splits docs into chunks by heading, keeps a keyword
index (SQLite FTS5) and vectors (sqlite-vec) in one SQLite file, and combines both when it searches.
We keep only the list of sources and a small loop that indexes them.

## What is indexed

[`libraries.json`](libraries.json) lists each source: a public GitHub repository, a full commit, the docs
folder and the file patterns. Third-party docs are pinned to the commit of the version we use, so a
search answers for that version. Our own `unset-sh/unset` entry follows `staging` and holds the
`AGENTS.md` files, `docs/`, the organisation rules and the `org-principles` books.

To change a version, edit its `version` and `ref` and run the index again. A changed `ref` re-indexes that
library from scratch.

## What leaves the computer

- Every chunk while indexing, and every search question, goes to OpenRouter's free
  `nvidia/nemotron-3.5-embed-1b:free` model. NVIDIA logs these inputs and may use them to improve its
  products ([model page](https://openrouter.ai/nvidia/nemotron-3.5-embed-1b:free)). Alex accepted this
  for public docs on 2026-11-30. Do not put secrets, personal data or private code in a search.
- The scraper reads the GitHub tree API without a login and raw files from `raw.githubusercontent.com`.
  `GH_CONFIG_DIR` points at an empty folder, so it cannot pick up a signed-in `gh` token.
- Telemetry is off ([config.yaml](config.yaml)) and local file access is disabled.

## Install and build (Mac)

```sh
mkdir -p .agents/tools/.runtime/docs-index
cp .agents/tools/docs-index/package.json .agents/tools/docs-index/package-lock.json .agents/tools/.runtime/docs-index/
(cd .agents/tools/.runtime/docs-index && npm ci --ignore-scripts --no-audit --no-fund)
python3 .agents/tools/run.py --approve      # Alex: approves the changed launcher catalog
export OPENROUTER_API_KEY=...                # Alex sets it; never paste it into a chat
bun .agents/tools/docs-index/index.ts        # index new libraries and changed pins
bun .agents/tools/docs-index/index.ts --refresh   # also refresh the ones already indexed
```

The index lives in `.agents/tools/.state/docs-index/` (ignored by Git) and can be deleted and rebuilt.

## Search

From a shell:

```sh
python3 .agents/tools/run.py docs-index-cli search svelte "how do I declare props" --limit 5
python3 .agents/tools/run.py docs-index-cli list
```

As MCP, enable `docs-index` from the `docs` profile. It starts read-only: `search_docs`, `list_libraries`,
`find_version`, `list_pages` and `read_page`. `fetch_url` is denied.

Without `OPENROUTER_API_KEY` the launcher refuses to start. Cloud sessions cannot reach OpenRouter or
`github.com` today, so the index is built and searched on the Mac.
