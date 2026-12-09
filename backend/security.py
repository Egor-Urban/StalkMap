# ./backend/security.py

import asyncio
import ipaddress
import json
import os
import threading
import time
from collections import OrderedDict
from urllib.parse import unquote, urlsplit

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse

MAX_BODY_BYTES = 25 * 1024 * 1024
LOGIN_BODY_BYTES = 4096
MAX_REQUESTS = 32
BODY_TIMEOUT = 15
LOGIN_BODY_TIMEOUT = 5
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(self)",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
}



def trusted_peer(host):
    try:
        address = ipaddress.ip_address(host)
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        networks = os.environ.get("STALKMAP_TRUSTED_PROXIES", "127.0.0.1,::1").split(",")
        for network in networks:
            if network.strip() and address in ipaddress.ip_network(network.strip(), strict=False):
                return True
    except ValueError:
        return False

    return False


def secure_request(request):
    if request.url.scheme == "https":
        return True
    if request.client and trusted_peer(request.client.host):
        return request.headers.get("x-forwarded-proto", "").lower() == "https"

    return False


def client_ip(request):
    peer = request.client.host if request.client else "unknown"
    if not trusted_peer(peer):
        return peer
    chain = request.headers.get("x-forwarded-for", "")
    if len(chain) > 1024:
        return peer
    addresses = chain.split(",")
    if len(addresses) > 16:
        return peer
    for raw in reversed(addresses):
        try:
            address = str(ipaddress.ip_address(raw.strip()))
        except ValueError:
            return peer
        if not trusted_peer(address):
            return address

    return peer


def same_origin(request):
    if request.headers.get("sec-fetch-site", "").lower() == "cross-site":
        return False
    origin = request.headers.get("origin")
    if not origin:
        return True
    try:
        parsed = urlsplit(origin)
        scheme = "https" if secure_request(request) else "http"

        return parsed.scheme == scheme and parsed.netloc.lower() == request.headers.get("host", "").lower()
    except ValueError:
        return False


def parse_payload(body):
    def parse_integer(value):
        if len(value) > 20:
            raise ValueError("Invalid number")

        return int(value)

    def reject_constant(value):
        raise ValueError("Invalid number")

    if body.count(b",") > 100000 or body.count(b"[") + body.count(b"{") > 100000:
        raise ValueError("JSON is too complex")
    try:
        payload = json.loads(body or b"{}", parse_int=parse_integer, parse_constant=reject_constant)
    except (ValueError, RecursionError, UnicodeError):
        raise ValueError("Invalid JSON") from None
    if not isinstance(payload, dict):
        raise ValueError("Expected a JSON object")
    pending = [(payload, 0)]
    count = 0
    while pending:
        value, depth = pending.pop()
        count += 1
        if depth > 32 or count > 100000:
            raise ValueError("JSON is too complex")
        if isinstance(value, (dict, list)) and count + len(pending) + len(value) > 100000:
            raise ValueError("JSON is too complex")
        if isinstance(value, dict):
            pending.extend((child, depth + 1) for child in value.values())
        elif isinstance(value, list):
            pending.extend((child, depth + 1) for child in value)

    return payload



class RequestRateLimiter:
    def __init__(self, limit=600, window=60, max_keys=10000):
        self.limit = limit
        self.window = window
        self.max_keys = max_keys
        self.entries = OrderedDict()
        self.lock = threading.Lock()


    def allow(self, key):
        now = time.monotonic()
        with self.lock:
            while self.entries:
                oldest = next(iter(self.entries))
                if self.entries[oldest][0] + self.window > now:
                    break
                self.entries.popitem(last=False)
            record = self.entries.get(key)
            if record is None:
                if len(self.entries) >= self.max_keys:
                    return False
                record = [now, 0]
                self.entries[key] = record
            if record[1] >= self.limit:
                return False
            record[1] += 1

        return True



class RequestGuardMiddleware:
    def __init__(self, app):
        self.app = app
        self.requests = threading.BoundedSemaphore(MAX_REQUESTS)
        self.uploads = threading.BoundedSemaphore(2)
        self.rate = RequestRateLimiter()


    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)

            return
        request = Request(scope)
        headers = dict(SECURITY_HEADERS)
        if secure_request(request):
            headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

        async def send_headers(message):
            if message["type"] == "http.response.start":
                existing = list(message.get("headers", []))
                names = {name.lower() for name, value in existing}
                for name, value in headers.items():
                    existing.append((name.lower().encode(), value.encode()))
                if b"cache-control" not in names:
                    existing.append((b"cache-control", b"no-store"))
                message["headers"] = existing
            await send(message)

        async def reject(status, message):
            extra = {"Connection": "close"}
            if status in {429, 503}:
                extra["Retry-After"] = "60" if status == 429 else "1"
            response = JSONResponse({"error": message}, status_code=status, headers=extra)
            await response(scope, receive, send_headers)

        if not self.rate.allow(client_ip(request)):
            await reject(429, "Too many requests")

            return
        if not self.requests.acquire(blocking=False):
            await reject(503, "Server is busy")

            return
        upload_slot = False
        try:
            if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
                if not same_origin(request):
                    await reject(403, "CSRF check failed")

                    return
                state = scope.setdefault("state", {})
                if request.url.path not in {"/api/login", "/api/logout"}:
                    token = unquote(request.cookies.get("stalkmap_sid", ""))
                    session = await run_in_threadpool(scope["app"].state.db.get_session, token)
                    if not session:
                        await reject(401, "Unauthorized")

                        return
                limit = LOGIN_BODY_BYTES if request.url.path in {"/api/login", "/api/logout"} else MAX_BODY_BYTES
                raw_length = request.headers.get("content-length")
                if raw_length:
                    try:
                        length = int(raw_length)
                    except ValueError:
                        await reject(400, "Invalid content length")

                        return
                    if length < 0 or length > limit:
                        await reject(413, "Payload too large")

                        return
                media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                if media_type and media_type != "application/json":
                    await reject(415, "JSON is required")

                    return
                if limit > LOGIN_BODY_BYTES:
                    upload_slot = self.uploads.acquire(blocking=False)
                    if not upload_slot:
                        await reject(503, "Server is busy")

                        return
                chunks = []
                size = 0
                try:
                    async with asyncio.timeout(LOGIN_BODY_TIMEOUT if limit == LOGIN_BODY_BYTES else BODY_TIMEOUT):
                        while True:
                            message = await receive()
                            if message["type"] == "http.disconnect":
                                return
                            chunk = message.get("body", b"")
                            size += len(chunk)
                            if size > limit:
                                await reject(413, "Payload too large")

                                return
                            chunks.append(chunk)
                            if not message.get("more_body", False):
                                break
                except TimeoutError:
                    await reject(408, "Request body timed out")

                    return
                try:
                    state["payload"] = await run_in_threadpool(parse_payload, b"".join(chunks))
                except ValueError as error:
                    await reject(400, str(error))

                    return
                body_headers = []
                for name, value in scope["headers"]:
                    if name.lower() != b"content-length":
                        body_headers.append((name, value))
                scope["headers"] = body_headers

                async def empty_body():
                    return {"type": "http.request", "body": b"", "more_body": False}

                await self.app(scope, empty_body, send_headers)
            else:
                await self.app(scope, receive, send_headers)
        finally:
            if upload_slot:
                self.uploads.release()
            self.requests.release()
