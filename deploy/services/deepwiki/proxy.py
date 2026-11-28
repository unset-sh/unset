#!/usr/bin/env python3
"""Authenticate the private DeepWiki tunnel and replace wildcard CORS."""

import asyncio
import base64
import hashlib
import hmac
import os
import re
import secrets
import stat
from urllib.parse import parse_qs

from repo_policy import loopback_origin

PASSWORD_PATH = os.environ.get("DEEPWIKI_PROXY_AUTH_FILE", "/run/deepwiki-proxy/password")
UPSTREAM_WEB = os.environ.get("DEEPWIKI_UPSTREAM_WEB", "deepwiki:3000")
UPSTREAM_API = os.environ.get("DEEPWIKI_UPSTREAM_API", "deepwiki:8001")
MAX_HEADER = 65536
MAX_BODY = 8 * 1024 * 1024
MAX_RESPONSE = 32 * 1024 * 1024
COOKIE = "deepwiki_session"
_SAFE_HEADER = re.compile(r"[A-Za-z0-9-]{1,40}(?:, ?[A-Za-z0-9-]{1,40})*\Z")
FETCH_PATCH = (
    b"<script>(function(){var orig=window.fetch;window.fetch=function(input,init){"
    b'var url=typeof input==="string"?input:(input&&input.url)||"";'
    b'if(url.indexOf("http://127.0.0.1:8001/")===0){init=Object.assign({},init||{},{credentials:"include"});}'
    b"return orig.call(this,input,init);};})();</script>"
)


class ProxyError(Exception):
    pass


def read_password(path=PASSWORD_PATH):
    """Read the operator password file. Never log or invent its contents."""
    parent = os.path.dirname(path)
    parent_stat = os.stat(parent, follow_symlinks=False)
    if parent_stat.st_uid != os.geteuid() or parent_stat.st_mode & 0o077:
        raise ProxyError("Proxy password directory permissions are invalid")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.geteuid()
            or info.st_mode & 0o077
            or info.st_nlink != 1
        ):
            raise ProxyError("Proxy password file permissions are invalid")
        data = os.read(fd, 4097)
    finally:
        os.close(fd)
    password = data.rstrip(b"\r\n")
    if not 16 <= len(password) <= 256 or any(c < 33 or c > 126 for c in password):
        raise ProxyError("Proxy password file is missing or invalid")
    return password


def header_map(head):
    fields = {}
    for line in head.split(b"\r\n")[1:]:
        if not line or b":" not in line:
            continue
        name, value = line.split(b":", 1)
        fields.setdefault(name.lower(), []).append(value.strip())
    return fields


def content_length(fields, limit):
    values = fields.get(b"content-length", [])
    if not values:
        return None
    if len(values) != 1 or not values[0].isdigit():
        raise ProxyError("Invalid content length")
    length = int(values[0])
    if length > limit:
        raise ProxyError("Body is too large")
    return length


def authorized(fields, password, sessions):
    cookie = b"; ".join(fields.get(b"cookie", []))
    for part in cookie.split(b";"):
        name, sep, token = part.strip().partition(b"=")
        if sep and name == COOKIE.encode() and token.decode("ascii", "ignore") in sessions:
            return True
    basic = fields.get(b"authorization", [])
    if len(basic) != 1 or not basic[0].lower().startswith(b"basic "):
        return False
    try:
        decoded = base64.b64decode(basic[0].split(None, 1)[1], validate=True)
    except (ValueError, IndexError):
        return False
    user, sep, supplied = decoded.partition(b":")
    if not sep or user != b"proxy":
        return False
    return hmac.compare_digest(hashlib.sha256(supplied).digest(), hashlib.sha256(password).digest())


def login_accepted(body, password):
    if len(body) > 4096:
        return False
    parsed = parse_qs(body.decode("ascii", "ignore"), keep_blank_values=False, strict_parsing=False)
    values = parsed.get("password", [])
    if len(values) != 1:
        return False
    supplied = values[0].encode("utf-8")
    return hmac.compare_digest(hashlib.sha256(supplied).digest(), hashlib.sha256(password).digest())


def cors_headers(request_origin, origin):
    if not origin or request_origin != origin.encode():
        return []
    requested = request_origin
    return [
        b"Access-Control-Allow-Origin: " + requested,
        b"Access-Control-Allow-Credentials: true",
        b"Vary: Origin",
    ]


def rewrite_response(head, body, request_origin, origin):
    """Drop upstream CORS headers and allow only the configured loopback origin."""
    status = head.split(b"\r\n", 1)[0]
    fields = header_map(head)
    if fields.get(b"content-encoding"):
        patched = body
    elif b"text/html" in b"; ".join(fields.get(b"content-type", [])).lower() and body:
        patched = inject_fetch_patch(body)
    else:
        patched = body
    kept = []
    for line in head.split(b"\r\n")[1:]:
        if not line or b":" not in line:
            continue
        name = line.split(b":", 1)[0].lower()
        if name in {b"access-control-allow-origin", b"access-control-allow-credentials", b"access-control-allow-methods", b"access-control-allow-headers", b"content-length", b"transfer-encoding", b"connection", b"keep-alive"}:
            continue
        kept.append(line)
    kept.extend(cors_headers(request_origin, origin))
    kept.append(b"Content-Length: " + str(len(patched)).encode())
    kept.append(b"Connection: close")
    return status + b"\r\n" + b"\r\n".join(kept) + b"\r\n\r\n", patched


def inject_fetch_patch(body):
    if b"</head>" in body:
        return body.replace(b"</head>", FETCH_PATCH + b"</head>", 1)
    return FETCH_PATCH + body


def response_bytes(status, reason, headers, body):
    lines = [f"HTTP/1.1 {status} {reason}".encode()]
    for name, value in headers:
        lines.append(f"{name}: {value}".encode())
    lines.append(b"Content-Length: " + str(len(body)).encode())
    lines.append(b"Connection: close")
    return b"\r\n".join(lines) + b"\r\n\r\n" + body


def unauthorized_page():
    body = (
        b"<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>DeepWiki</title></head>"
        b"<body><form method=\"post\" action=\"/_deepwiki_login\">"
        b"<label>Password <input type=\"password\" name=\"password\" autocomplete=\"current-password\" required></label> "
        b"<button type=\"submit\">Continue</button></form></body></html>"
    )
    return response_bytes(
        401,
        "Unauthorized",
        [("Cache-Control", "no-store"), ("Content-Type", "text/html; charset=utf-8"), ("WWW-Authenticate", 'Basic realm="DeepWiki"')],
        body,
    )


def preflight(origin, request_origin, requested_headers):
    if not origin or request_origin != origin.encode():
        return response_bytes(403, "Forbidden", [("Cache-Control", "no-store")], b"")
    allow_headers = b"Content-Type, Accept"
    if requested_headers and _SAFE_HEADER.fullmatch(requested_headers.decode("ascii", "ignore")):
        allow_headers = requested_headers
    headers = [
        ("Access-Control-Allow-Origin", origin),
        ("Access-Control-Allow-Credentials", "true"),
        ("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS"),
        ("Access-Control-Allow-Headers", allow_headers.decode()),
        ("Vary", "Origin"),
        ("Cache-Control", "no-store"),
    ]
    return response_bytes(204, "No Content", headers, b"")


async def read_headers(reader):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = await reader.read(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > MAX_HEADER:
            raise ProxyError("Headers are too large")
    head, sep, rest = data.partition(b"\r\n\r\n")
    if not sep:
        raise ProxyError("Incomplete headers")
    return head, rest


async def read_exact(reader, needed, initial):
    data = initial
    while len(data) < needed:
        chunk = await reader.read(min(65536, needed - len(data)))
        if not chunk:
            raise ProxyError("Incomplete body")
        data += chunk
    return data


async def read_limited(reader, initial, limit):
    data = bytearray(initial)
    while len(data) < limit:
        chunk = await reader.read(65536)
        if not chunk:
            return bytes(data)
        data += chunk
    raise ProxyError("Response is too large")


def decode_chunked(payload):
    output = bytearray()
    rest = payload
    while True:
        line, sep, rest = rest.partition(b"\r\n")
        if not sep:
            raise ProxyError("Incomplete chunked response")
        size_text = line.split(b";", 1)[0]
        try:
            size = int(size_text, 16)
        except ValueError:
            raise ProxyError("Invalid chunked response") from None
        if size == 0:
            return bytes(output)
        if len(rest) < size + 2:
            raise ProxyError("Incomplete chunked response")
        output += rest[:size]
        if len(output) > MAX_RESPONSE:
            raise ProxyError("Response is too large")
        rest = rest[size + 2 :]


async def pipe(reader, writer):
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError):
        pass
    finally:
        writer.close()


def split_host(value):
    host, sep, port = value.rpartition(":")
    if not sep or not port.isdigit():
        raise ProxyError("Upstream address is invalid")
    return host, int(port)


async def forward(head, body, upstream, request_origin, origin):
    fields = header_map(head)
    upgrade = b" ".join(fields.get(b"upgrade", [])).lower()
    host, port = split_host(upstream)
    remote_reader, remote_writer = await asyncio.wait_for(asyncio.open_connection(host, port), 10)
    request = head.split(b"\r\n", 1)[0]
    method = request.split(b" ", 1)[0]
    version = b"HTTP/1.1" if upgrade == b"websocket" else b"HTTP/1.0"
    line = request.rsplit(b" ", 1)[0] + b" " + version
    forwarded = [line]
    for raw in head.split(b"\r\n")[1:]:
        if not raw or b":" not in raw:
            continue
        name = raw.split(b":", 1)[0].lower()
        if name in {b"host", b"connection", b"keep-alive", b"transfer-encoding", b"proxy-authorization", b"proxy-connection"}:
            continue
        forwarded.append(raw)
    forwarded.append(b"Host: " + host.encode() + b":" + str(port).encode())
    forwarded.append(b"Connection: " + (b"Upgrade" if upgrade == b"websocket" else b"close"))
    if upgrade == b"websocket":
        forwarded.append(b"Upgrade: websocket")
    remote_writer.write(b"\r\n".join(forwarded) + b"\r\n\r\n" + body)
    await remote_writer.drain()
    response_head, rest = await asyncio.wait_for(read_headers(remote_reader), 60)
    if upgrade == b"websocket" and response_head.startswith(b"HTTP/1.1 101"):
        return remote_reader, remote_writer, response_head + b"\r\n\r\n", rest
    response_fields = header_map(response_head)
    if b"chunked" in b" ".join(response_fields.get(b"transfer-encoding", [])).lower():
        payload = await asyncio.wait_for(read_limited(remote_reader, rest, MAX_RESPONSE), 120)
        remote_writer.close()
        return None, None, *rewrite_response(response_head, decode_chunked(payload), request_origin, origin)
    length = content_length(response_fields, MAX_RESPONSE)
    if length is None:
        payload = await asyncio.wait_for(read_limited(remote_reader, rest, MAX_RESPONSE), 120)
    else:
        payload = await asyncio.wait_for(read_exact(remote_reader, length, rest), 120)
        payload = payload[:length]
    remote_writer.close()
    if method == b"HEAD":
        payload = b""
    return None, None, *rewrite_response(response_head, payload, request_origin, origin)


async def handle_client(reader, writer, upstream, password, sessions, origin, web):
    try:
        head, rest = await read_headers(reader)
        fields = header_map(head)
        if b"chunked" in b" ".join(fields.get(b"transfer-encoding", [])).lower():
            raise ProxyError("Chunked requests are not accepted")
        length = content_length(fields, MAX_BODY) or 0
        payload = await read_exact(reader, length, rest) if length else rest[:0]
        if length:
            payload = payload[:length]
        request = head.split(b"\r\n", 1)[0]
        method, target, _version = request.split(b" ", 2)
        request_origin = (fields.get(b"origin") or [b""])[0]
        if method == b"OPTIONS":
            requested = (fields.get(b"access-control-request-headers") or [b""])[0]
            writer.write(preflight(origin, request_origin, requested))
            await writer.drain()
            return
        if web and method == b"POST" and target.split(b"?", 1)[0] == b"/_deepwiki_login":
            if len(sessions) >= 32 or not login_accepted(payload, password):
                writer.write(unauthorized_page())
            else:
                token = secrets.token_urlsafe(32)
                sessions.add(token)
                body = b""
                writer.write(
                    response_bytes(
                        303,
                        "See Other",
                        [
                            ("Location", "/"),
                            ("Cache-Control", "no-store"),
                            ("Set-Cookie", f"{COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800"),
                        ],
                        body,
                    )
                )
            await writer.drain()
            return
        if not authorized(fields, password, sessions):
            writer.write(unauthorized_page() if web else response_bytes(401, "Unauthorized", [("WWW-Authenticate", 'Basic realm="DeepWiki"'), ("Cache-Control", "no-store")], b""))
            await writer.drain()
            return
        remote_reader, remote_writer, response_head, response_body = await forward(head, payload, upstream, request_origin, origin)
        writer.write(response_head)
        if remote_reader is None:
            writer.write(response_body)
            await writer.drain()
            return
        if response_body:
            writer.write(response_body)
            await writer.drain()
        await asyncio.gather(pipe(reader, remote_writer), pipe(remote_reader, writer))
    except (ProxyError, ValueError, ConnectionError, asyncio.IncompleteReadError, OSError):
        if not writer.is_closing():
            writer.write(response_bytes(400, "Bad Request", [("Cache-Control", "no-store")], b""))
            await writer.drain()
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except ConnectionError:
            pass


async def serve(password, sessions, origin, web_bind, api_bind, upstream_web, upstream_api):
    web_host, web_port = web_bind
    api_host, api_port = api_bind

    async def web(reader, writer):
        await handle_client(reader, writer, upstream_web, password, sessions, origin, True)

    async def api(reader, writer):
        await handle_client(reader, writer, upstream_api, password, sessions, origin, False)

    web_server = await asyncio.start_server(web, web_host, web_port)
    api_server = await asyncio.start_server(api, api_host, api_port)
    return web_server, api_server


def main():
    origin = loopback_origin()
    if not origin:
        raise SystemExit("DEEPWIKI_CORS_ORIGIN must be http://127.0.0.1:<port>")
    password = read_password()
    sessions = set()
    loop = asyncio.new_event_loop()
    web_server, api_server = loop.run_until_complete(
        serve(password, sessions, origin, ("0.0.0.0", 3000), ("0.0.0.0", 8001), UPSTREAM_WEB, UPSTREAM_API)
    )
    try:
        loop.run_until_complete(asyncio.gather(web_server.serve_forever(), api_server.serve_forever()))
    finally:
        web_server.close()
        api_server.close()


if __name__ == "__main__":
    main()
