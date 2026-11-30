"""One explicitly selected wiki run; no credentials or prompts in the durable ledger."""

import contextlib
import contextvars
from datetime import datetime, timezone
import fcntl
import json
import os
import re
from pathlib import Path
import sqlite3
import stat
import urllib.error
import urllib.request

MODEL = "gpt-6.2-sol"
ORIGIN = "https://api.openai.com/v1"
MAX_INPUT = 32768
MAX_OUTPUT = 16384
MAX_ATTEMPTS = 15
MAX_PAGES = 13
BUDGET_MICROUSD = 5_000_000
# Highest published short-context input rate, including 12h cache writes.
# Ordinary/default30m rates are lower. One micro-USD per token = $1/M tokens.
RESERVATION_MICROUSD = MAX_INPUT * 5 + MAX_OUTPUT * 10
RUN_ID = "deepwiki-public-first-20261128"
PUBLIC_REPO = "https://github.com/AsyncFuncAI/deepwiki-open"
APPROVED_REPO = PUBLIC_REPO
APPROVAL = None
SOURCE_ENTRIES = None
if os.environ.get("DEEPWIKI_OPENAI_PROFILE", "public") == "private":
    from api.clients.source_context import load_approval
    APPROVAL, SOURCE_ENTRIES = load_approval('/run/deepwiki-openai/approval.json')
    APPROVED_REPO = APPROVAL['source_root']
    RUN_ID = APPROVAL['run_id']
    BUDGET_MICROUSD = APPROVAL['budget_microusd']
    MAX_ATTEMPTS = APPROVAL['max_attempts']
elif os.environ.get("DEEPWIKI_OPENAI_PROFILE", "public") != "public":
    raise RuntimeError('Unknown OpenAI run profile')
LEDGER = Path("/run/deepwiki-openai/run.sqlite3")
KEY = Path("/run/deepwiki-openai-key/api-key")
PRICE_VALID_UNTIL = datetime(2026, 11, 29, tzinfo=timezone.utc)
_scope = contextvars.ContextVar("deepwiki_cloud_scope", default=None)


class Blocked(RuntimeError):
    """Safe error text only; upstream exceptions never cross this boundary."""


def safe_diagnostic(error):
    categories = {
        "AuthenticationError": "authentication", "PermissionDeniedError": "permission",
        "RateLimitError": "rate_limit_or_quota", "APITimeoutError": "timeout",
        "APIConnectionError": "connection", "BadRequestError": "invalid_request",
        "NotFoundError": "model_or_route_not_found", "InternalServerError": "provider_error",
    }
    category = categories.get(type(error).__name__, "invalid_or_interrupted_response")
    if isinstance(error, Blocked):
        return str(error)
    status = getattr(error, "status_code", None)
    suffix = f"; HTTP {status}" if type(status) is int and 100 <= status <= 599 else ""
    request_id = getattr(error, "request_id", None)
    if type(request_id) is str and re.fullmatch(r"req_[A-Za-z0-9_-]{1,100}", request_id):
        suffix += "; request " + request_id
    return category + suffix


def _private_file(path, flags):
    parent = path.parent.stat()
    if path.parent.is_symlink() or parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
        raise Blocked("Private directory permissions are invalid")
    fd = os.open(path, flags | os.O_NOFOLLOW)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
        os.close(fd)
        raise Blocked("Private file permissions are invalid")
    return fd


def read_key(path=KEY):
    try:
        fd = _private_file(path, os.O_RDONLY)
        with os.fdopen(fd, "rb") as source:
            data = source.read(4097).rstrip(b"\r\n")
        if not 20 <= len(data) <= 4096 or any(c < 33 or c > 126 for c in data):
            raise ValueError()
        return data.decode("ascii")
    except (OSError, ValueError):
        raise Blocked("OpenAI key file is missing or invalid") from None


def initialize(path=LEDGER):
    """Explicit operator action, never called by the application or on restart."""
    fd = None
    try:
        parent = path.parent.stat()
        if path.parent.is_symlink() or parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
            raise Blocked("Ledger directory must be private and owned by the operator")
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        fd = None
        lock_fd = os.open(path.with_suffix(".lock"), os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        os.close(lock_fd)
        with sqlite3.connect(path) as db:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("CREATE TABLE settings (run_id TEXT, budget INTEGER, attempts INTEGER, reservation INTEGER, model TEXT)")
            db.execute("INSERT INTO settings VALUES (?,?,?,?,?)", (RUN_ID, BUDGET_MICROUSD, MAX_ATTEMPTS, RESERVATION_MICROUSD, MODEL))
            db.execute("CREATE TABLE calls (id INTEGER PRIMARY KEY, scope TEXT, state TEXT, reserved INTEGER, counted INTEGER, input_used INTEGER, output_used INTEGER)")
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except (OSError, sqlite3.Error):
        raise Blocked("Ledger initialization refused; existing state is never reset") from None
    finally:
        if fd is not None:
            os.close(fd)


class Ledger:
    """Hold an exclusive cross-process lock through count, reservation and response."""

    def __init__(self, path=LEDGER):
        self.path = path
        self.fd = None
        self.db = None

    def __enter__(self):
        try:
            self.fd = _private_file(self.path.with_suffix(".lock"), os.O_RDWR)
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            checked = _private_file(self.path, os.O_RDWR)
            os.close(checked)
            self.db = sqlite3.connect(f"file:{self.path}?mode=rw", uri=True, timeout=0)
            self.db.execute("PRAGMA synchronous=FULL")
            settings = self.db.execute("SELECT * FROM settings").fetchall()
            expected = [(RUN_ID, BUDGET_MICROUSD, MAX_ATTEMPTS, RESERVATION_MICROUSD, MODEL)]
            if settings != expected:
                raise Blocked("Ledger policy does not match this approved run")
            return self
        except (OSError, sqlite3.Error, Blocked):
            self.__exit__(None, None, None)
            raise Blocked("Ledger unavailable, invalid, or in use") from None

    def __exit__(self, *args):
        if self.db is not None:
            self.db.close()
            self.db = None
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def summary(self):
        rows = self.db.execute("SELECT reserved,state FROM calls").fetchall()
        if any(type(r[0]) is not int or r[0] != RESERVATION_MICROUSD or r[1] not in ("pending", "complete", "blocked") for r in rows):
            raise Blocked("Ledger accounting is invalid")
        return {"attempts": len(rows), "reserved_microusd": sum(r[0] for r in rows), "blocked": any(r[1] != "complete" for r in rows)}

    def ensure_available(self):
        s = self.summary()
        if s["blocked"] or s["attempts"] >= MAX_ATTEMPTS or s["reserved_microusd"] + RESERVATION_MICROUSD > BUDGET_MICROUSD:
            raise Blocked("This run is blocked or its allowance is exhausted")

    def reserve(self, counted, scope):
        if type(counted) is not int or not 1 <= counted <= MAX_INPUT or scope not in ("wiki", "smoke"):
            raise Blocked("Input count or request scope is outside the approved bounds")
        self.db.execute("BEGIN IMMEDIATE")
        try:
            self.ensure_available()
            if scope == "smoke" and self.db.execute("SELECT 1 FROM calls WHERE scope='smoke'").fetchone():
                raise Blocked("The single smoke-test allowance is already used")
            result = self.db.execute("INSERT INTO calls(scope,state,reserved,counted) VALUES (?,'pending',?,?)", (scope, RESERVATION_MICROUSD, counted))
            self.db.commit()
            return result.lastrowid
        except BaseException:
            self.db.rollback()
            raise

    def complete(self, ticket, input_used, output_used):
        row = self.db.execute("SELECT counted,state FROM calls WHERE id=?", (ticket,)).fetchone()
        if not row or row[1] != "pending" or type(input_used) is not int or type(output_used) is not int or not 0 <= input_used <= row[0] or not 0 <= output_used <= MAX_OUTPUT:
            self.block(ticket)
            raise Blocked("Response usage could not be verified; run remains blocked")
        self.db.execute("UPDATE calls SET state='complete',input_used=?,output_used=? WHERE id=?", (input_used, output_used, ticket))
        self.db.commit()
        # Deliberately no refund: every attempt retains its full conservative reservation.

    def block(self, ticket):
        self.db.execute("UPDATE calls SET state='blocked' WHERE id=?", (ticket,))
        self.db.commit()


def _scope_parts():
    current = _scope.get()
    if isinstance(current, tuple) and len(current) == 2:
        return current
    return None, None


@contextlib.contextmanager
def wiki_scope(repo_url):
    if repo_url != APPROVED_REPO:
        raise Blocked("Only the approved repository snapshot may use this run")
    token = _scope.set(("wiki", repo_url))
    try:
        yield
    finally:
        _scope.reset(token)


def require_wiki_scope(repo_url, model):
    scope, current_repo = _scope_parts()
    if scope != "wiki" or current_repo != repo_url or repo_url != APPROVED_REPO or model != MODEL:
        raise Blocked("Cloud Q&A is disabled; choose Ollama in Ask")


def validate_structure(structure):
    pages = structure.pages
    ids = [p.id for p in pages]
    if not 1 <= len(pages) <= MAX_PAGES or len(set(ids)) != len(ids):
        raise Blocked("Wiki structure must contain 1–13 unique pages")
    return structure


def make_client(key):
    import httpx
    from openai import AsyncOpenAI

    http = httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=600.0)
    return AsyncOpenAI(api_key=key, base_url=ORIGIN, max_retries=0, timeout=600.0, http_client=http)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


async def _generate_via_broker(prompt, enabled):
    """Ask the key-holding sidecar for the one fixed call. This process has no key."""
    enabled = os.environ.get("DEEPWIKI_OPENAI_ENABLED") == "yes" if enabled is None else enabled
    if enabled is not True:
        raise Blocked("OpenAI generation is disabled")
    scope, repo_url = _scope_parts()
    if scope not in ("wiki", "smoke") or repo_url != APPROVED_REPO or os.environ.get("DEEPWIKI_EMBEDDER_TYPE") != "ollama":
        raise Blocked("Cloud request scope or local embedding configuration is invalid")
    base = os.environ.get("DEEPWIKI_OPENAI_BROKER_URL", "")
    if not re.fullmatch(r"http://openai-broker:[0-9]{1,5}", base):
        raise Blocked("OpenAI broker is not configured")
    if type(prompt) is not str or not prompt.strip() or len(prompt.encode("utf-8")) > 1_000_000:
        raise Blocked("Prompt is empty or too large")
    payload = json.dumps({"prompt": prompt, "scope": scope, "repo_url": repo_url, "model": MODEL}).encode()
    request = urllib.request.Request(
        base + "/generate", data=payload, method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=600) as response:
            raw = response.read(1_100_000)
            status = response.status
    except urllib.error.HTTPError as error:
        raw = error.read(4096)
        status = error.code
    except (OSError, urllib.error.URLError):
        raise Blocked("OpenAI broker refused the request") from None
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise Blocked("OpenAI broker refused the request") from None
    if status != 200 or type(parsed) is not dict or set(parsed) != {"text"} or type(parsed["text"]) is not str:
        message = parsed.get("error") if type(parsed) is dict else None
        if type(message) is str and message and len(message) <= 300 and "\n" not in message and "\x00" not in message:
            raise Blocked(message)
        raise Blocked("OpenAI broker refused the request")
    return parsed["text"]


async def generate(prompt, *, enabled=None, ledger_path=LEDGER, key_path=KEY):
    if os.environ.get("DEEPWIKI_OPENAI_ROLE") == "indexer":
        return await _generate_via_broker(prompt, enabled)
    enabled = os.environ.get("DEEPWIKI_OPENAI_ENABLED") == "yes" if enabled is None else enabled
    if enabled is not True:
        raise Blocked("OpenAI generation is disabled")
    scope, current_repo = _scope_parts()
    if scope not in ("wiki", "smoke") or os.environ.get("DEEPWIKI_EMBEDDER_TYPE") != "ollama":
        raise Blocked("Cloud request scope or local embedding configuration is invalid")
    if scope == "wiki" and current_repo != APPROVED_REPO:
        raise Blocked("Only the approved repository snapshot may use this run")
    if datetime.now(timezone.utc) >= PRICE_VALID_UNTIL:
        raise Blocked("The reviewed pricing window expired; review is required")
    if type(prompt) is not str or not prompt.strip() or len(prompt.encode("utf-8")) > 1_000_000:
        raise Blocked("Prompt is empty or too large")
    with Ledger(ledger_path) as ledger:
        ledger.ensure_available()
        client = make_client(read_key(key_path))
        ticket = None
        try:
            # Exact same model/input for count and generation; no tools/history/schema additions.
            request = {"model": MODEL, "input": prompt, "reasoning": {"effort": "low"}}
            counted = await client.responses.input_tokens.count(**request)
            ticket = ledger.reserve(counted.input_tokens, scope)
            stream = await client.responses.create(**request, stream=True, max_output_tokens=MAX_OUTPUT,
                store=False, service_tier="default")
            text = []
            total_chars = 0
            final = None
            async with stream:
                async for event in stream:
                    kind = event.type
                    if kind == "response.output_text.delta":
                        if type(event.delta) is not str:
                            raise Blocked("Malformed response text")
                        total_chars += len(event.delta)
                        if total_chars > 1_000_000:
                            raise Blocked("Response exceeded the local text bound")
                        text.append(event.delta)
                    elif kind == "response.completed":
                        if final is not None:
                            raise Blocked("Duplicate terminal response")
                        final = event.response
                    elif kind in ("response.failed", "response.incomplete", "error") or "refusal" in kind:
                        raise Blocked("OpenAI response was not complete")
            answer = "".join(text)
            if final is None or final.status != "completed" or final.model != MODEL or final.service_tier != "default" or not answer.strip():
                raise Blocked("OpenAI response status, model, tier or text could not be verified")
            usage = final.usage
            if usage is None or usage.total_tokens != usage.input_tokens + usage.output_tokens:
                raise Blocked("OpenAI usage is missing or inconsistent")
            ledger.complete(ticket, usage.input_tokens, usage.output_tokens)
            return answer
        except BaseException as error:
            if ticket is not None:
                ledger.block(ticket)
            phase = "generation blocked" if ticket is not None else "preflight refused"
            raise Blocked("OpenAI " + phase + ": " + safe_diagnostic(error)) from None
        finally:
            try:
                await client.close()
            except BaseException:
                if ticket is not None:
                    ledger.block(ticket)
                raise Blocked("OpenAI transport cleanup failed; run remains blocked") from None


async def smoke():
    token = _scope.set(("smoke", APPROVED_REPO))
    try:
        text = await generate("Reply with the single word READY. This is a public synthetic connectivity test.")
        if text.strip() != "READY":
            raise Blocked("Synthetic response did not match the expected result")
        print(json.dumps({"synthetic_smoke": "passed"}))
    finally:
        _scope.reset(token)


if __name__ == "__main__":
    import asyncio
    import sys

    if sys.argv[1:] == ["initialize"]:
        initialize()
        print("Initialized the single approved run; no model request sent")
    elif sys.argv[1:] == ["smoke"]:
        asyncio.run(smoke())
    elif sys.argv[1:] == ["status"]:
        with Ledger() as ledger:
            print(json.dumps(ledger.summary()))
    else:
        raise SystemExit("Usage: bounded_openai.py initialize|smoke|status")
