# Proposed Grok generation with local retrieval

**Inactive and not deployed.** No xAI key was read, no API request was sent and no billing was configured.
The existing Grok app/account does not supply API authorization to DeepWiki. xAI documents shared sign-in
but separate Grok and API billing; the API requires its own key and available API credits.
[Account distinction](https://docs.x.ai/developers/faq/accounts),
[API quickstart](https://docs.x.ai/developers/quickstart).

This proposal targets the existing pinned DeepWiki image; it adds no application dependency, proxy service,
image upgrade or host publication. The owner must provision a new xAI key privately on CT631, outside the
checkout, before activation. Never paste the key into chat or reuse a Grok app session credential.

## Which work runs where

| Work                                       | Proposed execution                                            | Selection                                                                  |
| ------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Wiki structure and page writing            | xAI `grok-4.7` at `https://api.x.ai/v1`                       | Select this model explicitly when generating.                              |
| Repository embeddings and vector retrieval | Existing local Ollama `nomic-embed-text:v1.5` and local index | `DEEPWIKI_EMBEDDER_TYPE=ollama`; existing embedder.json stays unchanged.   |
| Questions about the repository             | Local Ollama `qwen3:1.7b`, when explicitly selected in Ask    | Ask has its own model selector; switching it does not regenerate the wiki. |
| Reading the completed wiki                 | Local saved wiki JSON                                         | No inference is required.                                                  |

**The UI does not automatically separate authoring and question-answering defaults.** Ask initially
inherits the wiki page's provider/model, and loading a cached wiki restores its authoring provider/model.
After opening a Grok-authored wiki, select Ollama in Ask before submitting a local-only question. That
choice lives in the mounted Ask component, not a persistent per-repository local-only policy. A guaranteed
local Q&A default would require a separately reviewed UI/routing change. The catalog's global default
remains Ollama to avoid making new sessions cloud-first, but it cannot override this cache inheritance.
[Ask state and selector](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/src/components/Ask.tsx#L137),
[parent provider propagation](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/src/app/%5Bowner%5D/%5Brepo%5D/page.tsx#L1150).

Local retrieval does not make cloud generation local: repository structure, README and retrieved code
excerpts needed to write the wiki are sent to xAI. Only the already-approved public test repository is
within initial acceptance scope. xAI documents no training on API inputs/outputs without permission and
default 30-day audit retention. A Grok app privacy setting is not proof of the API team's retention setting.
[API data policy](https://docs.x.ai/developers/faq/security).

## Compatibility with the pinned image

The deployed image contains AdalFlow 1.1.3 and OpenAI Python 2.52.0, verified by an offline metadata/source
inspection. Plain `OPENAI_BASE_URL` is insufficient: AdalFlow's constructor supplies an explicit OpenAI
origin, which wins over the SDK environment default. DeepWiki's LiteLLM subclass also passes constructor
arguments removed from this AdalFlow version; its expected chat-stream shape differs from the newer
Responses flow. Do not activate those routes based only on the upstream README.

The existing **OpenRouter-named adapter** independently supports a custom base URL and standard Chat
Completions JSON. This proposal points that adapter directly to xAI. No OpenRouter account, key,
intermediary or LiteLLM service is involved; the model ID is `grok-4.7`, without a provider prefix. The
upstream UI still labels the adapter OpenRouter. It buffers each response and has a 900-second request
timeout. xAI still documents Chat Completions compatibility but deprecates it in favor of Responses.
[Pinned adapter](https://github.com/AsyncFuncAI/deepwiki-open/blob/9c28366cf43345e570a2440e008942b29dba9a20/api/clients/openrouter.py#L61),
[xAI compatibility](https://docs.x.ai/developers/model-capabilities/legacy/chat-completions).

The adapter logs request/response bodies at INFO. The supported `/app/log_cfg.json` override discards
that specific client logger, including raw upstream error bodies, while retaining other task metadata.
This is not a general redaction layer for every upstream log or response. Keep debug logging disabled and
validate the public synthetic request before processing any private source.

## Model and cost review

Checked 2026-11-28: `grok-4.7` is the current flagship and was released in September 2026. It has a 500k
context; below 200k prompt tokens, published prices are $2/input, $0.50/cached-input and $6/output per
million tokens. At 200k or more they are $4/$1/$12. Its default reasoning effort is high. This adapter does
not forward reasoning-effort or maximum-output settings, so adding them to generator.json would not
enforce a budget. The measured 23,427-token local structure prompt is only an approximate scale indicator:
xAI tokenization differs and page generation adds more requests and outputs.
[Model details](https://docs.x.ai/developers/models/grok-4.7),
[release history](https://docs.x.ai/developers/release-notes).

Other documented choices are `grok-4.6` and `grok-4.5` ($2/$6 input/output below 200k), `grok-4.3` and the
dated `grok-4.20-0309-non-reasoning` ($1.25/$2.50). The dated non-reasoning option avoids a reasoning
default and is a possible lower-cost alternative, not selected here. Older `grok-4-1-fast-*` names are
retired aliases and can be redirected at new prices; do not use their historical cheap rates.
[Pricing](https://docs.x.ai/developers/pricing),
[retired aliases](https://docs.x.ai/developers/migration/may-15-retirement).

The owner must approve a spending amount before activation. Use a dedicated API billing scope with an
owner-chosen prepaid amount, automatic top-ups disabled and invoiced spending limit 0 if prepaid-only
operation is intended. A postpaid limit does not cap existing prepaid-credit consumption. This proposal
serializes wiki tasks/pages and disables automatic page retries; it does not implement a dollar ceiling.
No credits were purchased and no payment settings were accessed.
[Billing controls](https://docs.x.ai/console/billing).

## Activation prerequisites and proposed file selection

1. Owner confirms API access, selected model and cost allowance in the xAI Console.
2. Owner writes a new API key directly to `/srv/deepwiki-private/xai-api-key` on CT631, a regular file with
   mode `0600` inside a `0700` directory. The key must never be put in deployment.env, Compose interpolation, arguments,
   source control or chat. No key-provisioning command is run by this proposal.
3. Review these files. Preserve the base image, local embedder/index, CPU-only Ollama and no-publication
   override. A short local embedding/query still uses CPU and needs the existing thermal precautions.
4. For a later approved activation, copy only these nonsecret proposal files to the service's
   `proposed-xai/` directory and add `-f proposed-xai/compose.yaml` **last** to the existing base,
   no-publication and CPU override selection. Supply the key-file path and set
   `DEEPWIKI_XAI_APPROVED=yes` only after the preceding decisions. Recreate only DeepWiki, not Ollama or
   its model volume. Resolve its new container IP before repairing the existing SSH relay if necessary.
5. Validate one approved synthetic/public request and selected model/provider, then generate the public
   wiki. Preserve any existing result before replacement. The cache key excludes provider/model, so a
   successful old cache can otherwise be served instead of invoking Grok.

The loader fails before startup if approval, exact origin, local embedding selection or private key file
is missing/invalid. It loads the key into process memory and then uses the upstream start script; it is
not present in Docker's configured environment. That script starts both API and Node in the same
container, so they inherit the process environment. It does not make the key a browser variable.

Remove this proposed override from the selection and recreate only DeepWiki to return to the active
local catalog. Key revocation remains an owner action. Do not remove the repository, index or model volumes.
Actual authenticated xAI compatibility and cost remain unverified until owner-approved activation.

## Offline verification

`python3 proposed-xai/verify-offline.py` checks the private-file and startup guards and the inactive catalog.
An additional `--adapter` mode was run inside the pinned image with a cleared environment, bundled
tokenizer cache, synthetic credential, denied DNS/socket connections and mocked HTTP. It verified the
actual adapter's URL, request shape, response extraction and independent local embedding selection.
This was not an authenticated xAI request. Compose rendering also verified no published ports, approval
defaulting to `no`, missing secret-reference rejection and absence of key values from the configured
environment. See `validation.json` for source identities and file hashes.
