# ./backend/api.py

import base64
import hashlib
import logging
import mimetypes
import os
import secrets
import sqlite3
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import unquote

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from backend.security import RequestGuardMiddleware, client_ip, same_origin, secure_request
from backend.database import StalkDatabase
from config import DB_PATH, PROJECT_DIR

log = logging.getLogger(__name__)
COOKIE_NAME = "stalkmap_sid"
SESSION_TTL = 30 * 24 * 60 * 60
APP_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; worker-src 'self'; "
    "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://server.arcgisonline.com; "
    "connect-src 'self' https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://server.arcgisonline.com; "
    "frame-ancestors 'self' https://web.telegram.org; base-uri 'self'; form-action 'self'"
)
PUBLIC_ASSETS = {
    "favicon.svg", "assets/site_icon.png", "manifest.webmanifest", "assets/eye-open.svg",
    "assets/eye-closed.svg", "assets/Graffiti1CTT.ttf",
}
PUBLIC_DATA = {"categories.json", "marks.json", "routes.json"}
BROWSER_DIRS = {"api", "map", "math", "ui", "utils"}
STATIC_ALIASES = {
    "src/map/mapEngine.js": "src/map/map_engine.js",
    "src/map/tileCache.js": "src/map/tile_cache.js",
    "src/map/tileLoader.js": "src/map/tile_loader.js",
    "src/ui/floatingPos.js": "src/ui/floating_pos.js",
    "src/ui/itemModal.js": "src/ui/item_modal.js",
    "src/ui/markerLayer.js": "src/ui/marker_layer.js",
    "src/ui/popupCard.js": "src/ui/popup_card.js",
    "src/ui/routeModal.js": "src/ui/route_modal.js",
}



def get_db(request: Request):
    return request.app.state.db


def get_session(request: Request, db=Depends(get_db)):
    token = unquote(request.cookies.get(COOKIE_NAME, ""))

    return db.get_session(token)


def get_payload(request: Request):
    return request.state.payload


def require_session(session=Depends(get_session)):
    if not session:
        raise HTTPException(401, "Unauthorized")

    return session


def get_owner(request: Request, session=Depends(require_session), db=Depends(get_db)):
    raw_owner = request.query_params.get("userId", request.headers.get("x-map-user-id"))
    if raw_owner in (None, ""):
        return session["userId"]
    if session["role"] != "admin":
        raise HTTPException(403, "Forbidden")
    try:
        owner = int(raw_owner)
    except (ValueError, TypeError):
        raise HTTPException(404, "User not found") from None
    if not 0 < owner <= 9007199254740991 or not db.get_user_by_id(owner):
        raise HTTPException(404, "User not found")

    return owner


def check_kind(kind):
    if kind not in {"items", "routes"}:
        raise HTTPException(404, "Not Found")


def static_allowed(relative):
    if relative in {"index.html", "sw.js"} or relative in PUBLIC_ASSETS:
        return True
    parts = relative.split("/")
    if relative.startswith("assets/"):
        return relative == "assets/ui-icons.svg"
    if len(parts) == 2 and parts[0] == "data":
        return parts[1] in PUBLIC_DATA
    if relative in {"src/app.js", "src/styles.css"}:
        return True
    if len(parts) >= 3 and parts[0] == "src" and parts[1] in BROWSER_DIRS:
        return Path(relative).suffix in {".js", ".css"}

    return False


def create_app(db_path=None, root_dir=None, console_start=None):
    root = Path(root_dir or PROJECT_DIR).resolve()
    database_path = str(db_path or DB_PATH)

    @asynccontextmanager
    async def lifespan(app):
        app.state.db = await run_in_threadpool(StalkDatabase, database_path)
        if console_start:
            console_start(app.state.db)
        try:
            yield
        finally:
            await run_in_threadpool(app.state.db.close)

    app = FastAPI(title="Stalk Map", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(GZipMiddleware, minimum_size=512, compresslevel=4)
    app.state.auth_slots = threading.BoundedSemaphore(2)
    app.add_middleware(RequestGuardMiddleware)
    allowed_hosts = os.environ.get("STALKMAP_ALLOWED_HOSTS", "")
    if allowed_hosts:
        hosts = []
        for host in allowed_hosts.split(","):
            if host.strip():
                hosts.append(host.strip())
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request, error):
        return JSONResponse({"error": str(error.detail)}, status_code=error.status_code, headers=error.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, error):
        return JSONResponse({"error": "Invalid request"}, status_code=400)

    @app.exception_handler(sqlite3.Error)
    async def database_error(request, error):
        log.error("Database request failed (%s)", type(error).__name__)

        return JSONResponse({"error": "Database is unavailable"}, status_code=503, headers={"Retry-After": "1"})

    @app.exception_handler(ValueError)
    async def input_error(request, error):
        return JSONResponse({"error": str(error)}, status_code=400)

    @app.api_route("/robots.txt", methods=["GET", "HEAD"])
    def robots(request: Request):
        content = b"User-agent: *\nDisallow: /\n"
        headers = {"Cache-Control": "public, max-age=86400", "Content-Length": str(len(content))}
        if request.method == "HEAD":
            content = b""

        return Response(content, media_type="text/plain", headers=headers)

    @app.api_route("/login", methods=["GET", "HEAD"])
    def login_page(request: Request, session=Depends(get_session)):
        if session:
            return RedirectResponse("/", status_code=302)
        nonce = base64.b64encode(secrets.token_bytes(16)).decode()
        html = (root / "login.html").read_text().replace("__CSP_NONCE__", nonce).encode()
        csp = f"default-src 'self'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'self' https://web.telegram.org; base-uri 'self'; form-action 'self'"
        headers = {"Content-Security-Policy": csp, "Content-Length": str(len(html))}
        if request.method == "HEAD":
            html = b""

        return Response(html, media_type="text/html", headers=headers)

    @app.post("/api/login")
    def login(request: Request, payload=Depends(get_payload), db=Depends(get_db)):
        username = payload.get("username")
        password = payload.get("password")
        clean = username.strip() if isinstance(username, str) else ""
        ip = client_ip(request)
        clean = clean[:64]
        if not app.state.auth_slots.acquire(blocking=False):
            return JSONResponse({"error": "Server is busy"}, status_code=503, headers={"Retry-After": "1"})
        try:
            retry = db.reserve_login(ip, clean)
            if retry:
                return JSONResponse({"error": "Too many login attempts", "retryAfterSec": retry}, status_code=429, headers={"Retry-After": str(retry)})
            user = db.authenticate_user(username, password)
            if not user:
                db.record_login(clean, ip, False, "invalid_credentials")

                return JSONResponse({"error": "Invalid credentials"}, status_code=401)
            token = db.create_session(user["id"], user["password_hash"])
            if not token:
                return JSONResponse({"error": "Invalid credentials"}, status_code=401)
            db.reset_login_user(clean)
        finally:
            app.state.auth_slots.release()
        db.record_login(user["username"], ip, True)
        response = JSONResponse({"ok": True, "username": user["username"]})
        response.set_cookie(COOKIE_NAME, token, max_age=SESSION_TTL, httponly=True, secure=secure_request(request) or os.environ.get("STALKMAP_COOKIE_SECURE") == "1", samesite="strict", path="/")

        return response

    @app.post("/api/logout")
    def logout(request: Request, db=Depends(get_db)):
        db.delete_session(unquote(request.cookies.get(COOKIE_NAME, "")))
        response = JSONResponse({"ok": True}, headers={"Clear-Site-Data": '"cache"'})
        response.set_cookie(COOKIE_NAME, "", max_age=0, httponly=True, secure=secure_request(request) or os.environ.get("STALKMAP_COOKIE_SECURE") == "1", samesite="strict", path="/")

        return response

    @app.get("/api/auth/me")
    def auth_me(session=Depends(get_session)):
        if not session:
            return JSONResponse({"authenticated": False, "error": "Unauthorized"}, status_code=401)

        return {"authenticated": True, "userId": session["userId"], "username": session["username"], "role": session["role"]}

    @app.get("/api/admin/users")
    def admin_users(session=Depends(require_session), db=Depends(get_db)):
        if session["role"] != "admin":
            raise HTTPException(403, "Forbidden")

        return {"users": db.list_users()}

    @app.get("/api/photos/{photo_id}")
    def photo(photo_id: int, session=Depends(require_session), db=Depends(get_db)):
        if not 0 < photo_id <= 9007199254740991:
            raise HTTPException(404, "Not Found")
        owner = session["userId"]
        if session["role"] == "admin":
            owner = None
        image = db.get_photo(photo_id, owner)
        if not image:
            raise HTTPException(404, "Not Found")
        headers = {"Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "no-store", "Vary": "Cookie"}

        return Response(image["data"], media_type=image["mime_type"], headers=headers)

    @app.get("/api/{kind}")
    def list_entries(kind: str, request: Request, owner=Depends(get_owner), db=Depends(get_db)):
        check_kind(kind)
        before = None
        if "cursor" in request.query_params:
            try:
                before = int(request.query_params["cursor"] or "9007199254740991")
            except ValueError:
                raise HTTPException(400, "Invalid cursor") from None
            if not 0 < before <= 9007199254740991:
                raise HTTPException(400, "Invalid cursor")

        return JSONResponse(db.list_entries(kind, owner, before))

    @app.post("/api/{kind}", status_code=201)
    def create_entry(kind: str, payload=Depends(get_payload), owner=Depends(get_owner), db=Depends(get_db)):
        check_kind(kind)
        entry = db.save_entry(kind, payload, owner)
        key = "item" if kind == "items" else "route"

        return {key: entry}

    @app.put("/api/{kind}/{entry_id}")
    def update_entry(kind: str, entry_id: int, payload=Depends(get_payload), owner=Depends(get_owner), db=Depends(get_db)):
        check_kind(kind)
        if not 0 < entry_id <= 9007199254740991:
            raise HTTPException(404, "Not Found")
        entry = db.save_entry(kind, payload, owner, entry_id)
        key = "item" if kind == "items" else "route"
        if not entry:
            raise HTTPException(404, key.title() + " not found")

        return {key: entry}

    @app.delete("/api/{kind}/{entry_id}")
    def delete_entry(kind: str, entry_id: int, owner=Depends(get_owner), db=Depends(get_db)):
        check_kind(kind)
        if not 0 < entry_id <= 9007199254740991:
            raise HTTPException(404, "Not Found")
        if not db.delete_entry(kind, entry_id, owner):
            raise HTTPException(404, "Entry not found")

        return {"ok": True}

    @app.api_route("/{file_path:path}", methods=["GET", "HEAD"])
    def static_file(file_path: str, request: Request, session=Depends(get_session)):
        relative = file_path or "index.html"
        if relative not in PUBLIC_ASSETS and not session:
            if relative == "index.html":
                return RedirectResponse("/login", status_code=302)
            raise HTTPException(401, "Unauthorized")
        if "\\" in relative or "\0" in relative or any(part in {"", ".", ".."} for part in relative.split("/")):
            raise HTTPException(403, "Forbidden")
        relative = STATIC_ALIASES.get(relative, relative)
        try:
            path = (root / relative).resolve()
        except (OSError, RuntimeError):
            raise HTTPException(403, "Forbidden") from None
        if not static_allowed(relative) or not path.is_relative_to(root) or path.relative_to(root).as_posix() != relative:
            raise HTTPException(403, "Forbidden")
        if not path.is_file():
            raise HTTPException(404, "Not Found")
        headers = {"Cache-Control": "no-cache"}
        if relative in PUBLIC_ASSETS:
            headers["Cache-Control"] = "public, max-age=86400"
        if path.suffix == ".html":
            headers.update({"Cache-Control": "no-store", "Content-Security-Policy": APP_CSP})
        else:
            stat = path.stat()
            etag = '"' + hashlib.sha256(f"{stat.st_mtime_ns}-{stat.st_size}".encode()).hexdigest()[:16] + '"'
            headers["ETag"] = etag
            if request.headers.get("if-none-match") == etag:
                return Response(status_code=304, headers=headers)
        mime = mimetypes.guess_type(path)[0]
        if path.suffix == ".js":
            mime = "application/javascript"
        if path.suffix == ".webmanifest":
            mime = "application/manifest+json"

        return FileResponse(path, media_type=mime, headers=headers)

    return app
