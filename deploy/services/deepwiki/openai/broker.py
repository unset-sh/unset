#!/usr/bin/env python3
"""One fixed OpenAI call. The indexing container does not mount the key file."""

import json
import os

MAX_BODY = 1_100_000


class BrokerRefusal(Exception):
    pass


def accept_call(payload, model, approved_repo):
    """Reject every shape other than the one fixed generation call."""
    if type(payload) is not dict or set(payload) != {"prompt", "scope", "repo_url", "model"}:
        raise BrokerRefusal("OpenAI broker refused the request")
    scope = payload["scope"]
    repo_url = payload["repo_url"]
    if (
        scope not in ("wiki", "smoke")
        or payload["model"] != model
        or type(payload["prompt"]) is not str
        or type(repo_url) is not str
    ):
        raise BrokerRefusal("OpenAI broker refused the request")
    if scope == "smoke" and repo_url != approved_repo:
        raise BrokerRefusal("Only the approved repository snapshot may use this run")
    return scope, repo_url, payload["prompt"]


async def perform(payload):
    os.environ["DEEPWIKI_OPENAI_ROLE"] = "broker"
    from api.clients.bounded_openai import APPROVED_REPO, MODEL, Blocked, _scope, generate, wiki_scope

    try:
        scope, repo_url, prompt = accept_call(payload, MODEL, APPROVED_REPO)
    except BrokerRefusal as error:
        raise Blocked(str(error)) from None
    if scope == "wiki":
        with wiki_scope(repo_url):
            text = await generate(prompt)
    else:
        token = _scope.set(("smoke", APPROVED_REPO))
        try:
            text = await generate(prompt)
        finally:
            _scope.reset(token)
    return {"text": text}


def _response(status, payload):
    body = json.dumps(payload).encode()
    reason = "OK" if status == 200 else "Forbidden"
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode()
    return head + body


async def handle(reader, writer):
    try:
        data = b""
        while b"\r\n\r\n" not in data and len(data) <= 65536:
            chunk = await reader.read(4096)
            if not chunk:
                break
            data += chunk
        head, sep, rest = data.partition(b"\r\n\r\n")
        if not sep:
            writer.write(_response(403, {"error": "OpenAI broker refused the request"}))
            await writer.drain()
            return
        request = head.split(b"\r\n", 1)[0]
        if request in (b"GET /health HTTP/1.1", b"GET /health HTTP/1.0"):
            body = b'{"status":"ok"}'
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                + str(len(body)).encode()
                + b"\r\nConnection: close\r\n\r\n"
                + body
            )
            await writer.drain()
            return
        if not request.startswith(b"POST /generate "):
            writer.write(_response(403, {"error": "OpenAI broker refused the request"}))
            await writer.drain()
            return
        length = 0
        for line in head.split(b"\r\n")[1:]:
            name, found, value = line.partition(b":")
            if found and name.lower() == b"content-length" and value.strip().isdigit():
                length = int(value.strip())
        if length <= 0 or length > MAX_BODY:
            writer.write(_response(403, {"error": "OpenAI broker refused the request"}))
            await writer.drain()
            return
        while len(rest) < length:
            chunk = await reader.read(min(65536, length - len(rest)))
            if not chunk:
                break
            rest += chunk
        try:
            result = await perform(json.loads(rest[:length].decode("utf-8")))
            writer.write(_response(200, result))
        except Exception as error:
            message = str(error)
            if type(error).__name__ not in {"Blocked", "BrokerRefusal"} or not message:
                message = "OpenAI broker refused the request"
            writer.write(_response(403, {"error": message}))
        await writer.drain()
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except ConnectionError:
            pass


def main():
    import asyncio

    loop = asyncio.new_event_loop()
    server = loop.run_until_complete(asyncio.start_server(handle, "0.0.0.0", 8099))
    loop.run_until_complete(server.serve_forever())


if __name__ == "__main__":
    main()
