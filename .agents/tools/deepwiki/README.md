# Generate documentation through the private DeepWiki MCP

The `deepwiki-generation` MCP lets the documentation specialist prepare, start and monitor an explicit
wiki-generation plan on the homelab. It uses the existing OpenAI integration for authoring and publishes
completed pages to the private DeepWiki instance. The separate `deepwiki` MCP connects to Cognition's
hosted public-repository service.

## Generate a wiki

Use the `documentation-engineer` specialist for a substantial documentation task. It reads the
[human-documentation skill](../../../.claude/skills/org-documentation/SKILL.md), the affected folder's
instructions and the [repository page plan](../../deepwiki/wiki.json).

1. Review and commit the page plan with the source it describes. Each page specifies its title, purpose,
   parent and exact source files. Repository notes set shared priorities. The plan determines every page;
   it replaces automatic structure planning for this adapter.
2. Call `prepare_generation` with that full commit SHA. Preparation reads committed Git blobs, validates
   every page's source context and scans the selected files and plan locally for secrets. It returns a
   prepared identity, page inventory, coverage counts and conservative cost reservation. No source is
   uploaded and no model is called. Review omissions as well as included files; a clean scan alone does
   not establish that the selection contains no sensitive data.
3. With authorization covering the selected private-source flow and spending limit, call
   `start_generation` with the prepared identity and `budget_usd`. There is no default allowance. The
   allowance is specific to this run; prior completed runs do not fund it. Existing authorization for the
   current task remains valid.
4. Use `generation_status` to follow page progress. The worker proceeds independently of the MCP client.
   Use `cancel_generation` to stop that worker; cancellation retains its source, output and ledger and
   may leave an interrupted request charged. Repeating a start for the same identity does not create a
   second worker or reset the budget.
5. Use `generation_result` to obtain the completed page list and private wiki URL, or pass `page_id` to
   read one page. Completed private pages remain available after a failed or cancelled run for input review.
   Publication requires every planned page, valid source citations and a validated cache.
   Partial or failed results are retained for diagnosis and are not published as a completed wiki.

The tools are registered through [launchers.json](../launchers.json) and exported for Codex and Claude.
The dedicated `documentation` profile contains this integration. A new client session may be needed to
load new definitions. The server uses the installed official MCP SDK 1.32.2; it adds no application dependency.

## Improve the next generation

The specialist reviews every generated page against the committed sources and its planned purpose.
Check factual claims, source support, missing responsibilities and failure paths, hierarchy, stale
versions, current versus planned behaviour, and whether a reader can follow the explanation. Valid
citation ranges and a successful job establish provenance and completion, not semantic correctness.

For each defect, identify the cause and edit the owning input. Narrow or split an overloaded page;
include missing implementation and test evidence; clarify its purpose or parent; or add a reusable
instruction to `repo_notes`. Persist those corrections in the page plan so later sessions inherit them.
Check the pointed documents against their implementation before retaining their claims. Update assigned
stale documentation, remove irrelevant inputs and include missing authoritative files; hand cross-owner
source corrections to their owner.

Commit and prepare the revised plan, then verify the failed criterion against the next result. Regenerate
only within the current task's explicit source and spending authorization. A review does not create an
unlimited retry allowance. The specialist reports unresolved issues and remaining coverage gaps instead
of declaring that a longer wiki is automatically better.

## Configuration and limits

This is an authored adapter for DeepWiki-Open revision `9c28366cf43345e570a2440e008942b29dba9a20`.
Its plan is `.agents/deepwiki/wiki.json`; neither `.devin/wiki.json` nor `deepwiki.config.yaml` is implicitly
loaded by that pinned fork. Cognition documents `.devin/wiki.json` and its 30/80-page hosted limits in
[its own service documentation](https://docs.devin.ai/work-with-devin/deepwiki).

The fork's automatic planner requests 8–12 comprehensive pages, and the historical one-off OpenAI overlay
retains its 13-page bound. This separate worker follows the explicit plan. Its limits come from validated
input size, each page's complete source context, the model limits and the supplied budget. A page has
1–40 source files and at most 96,000 bytes of numbered context; target 80,000 bytes to leave prompt room.
The current snapshot selector excludes agent runtimes/state, vendor code and DeepWiki/Langfuse service
internals. The plan cannot bypass that selector.

The current reservation is US$0.327680 per page, using the reviewed worst input/cache-write rate and
maximum output length. The budget must cover all planned pages before starting, and the tool accepts
at most US$100 per run as an input safeguard. That ceiling is not spending authorization. These are
conservative token-charge reservations, not invoices; they depend on the [reviewed rate card](../../../deploy/services/deepwiki/generation/pricing.json)
and exclude taxes or unrelated account usage. An expired pricing record prevents generation until its
rates are checked and the deployed record is updated.

Each page receives its selected source directly. This workflow does not build embeddings, exercise local
Ask, or integrate Langfuse tracing. It makes a complete planned generation; incremental reuse of unchanged
pages is not implemented.

## Connection and checks

The MCP uses the existing SSH identity/agent to invoke one fixed controller on CT631, with a pinned public
host key. Source transfer uses structured standard input; no tool argument becomes a shell command.
There is no new public endpoint or local TCP listener. OpenAI credentials remain on the homelab and are
mounted read-only into the isolated worker; they are not returned through MCP.

From the repository root, after installing the existing isolated tool runtime:

```sh
python3 .agents/tools/run.py --check deepwiki-generation
node --test .agents/tools/deepwiki/project-mcp.test.mjs
python3 .agents/tools/deepwiki/test_prepare.py
python3 .agents/tools/export-clients.py --check
```

Preflight checks local prerequisites only. The [service guide](../../../deploy/services/deepwiki/generation/README.md)
covers deployment, worker isolation and recovery. The [verification record](../verification.json) distinguishes
synthetic tests and live handshakes from a paid generation run.
