# ./backend/database.py

import base64
import contextlib
import json
import hashlib
import logging
import math
import os
import secrets
import sqlite3
import tempfile
import threading
import time
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path

from backend.auth import BLOCKED_PASSWORDS, LEGACY_DEFAULT_PASSWORDS, hash_password, normalize_username, token_hash, verify_password
from backend.validation import IMAGE_TYPES, MAX_ENTRIES, MAX_PHOTOS, MAX_PHOTO_BYTES, MAX_USER_PHOTO_BYTES, check_image, validate_payload

log = logging.getLogger(__name__)
ITEM_KEYS = {
    "category_id": "categoryId", "min_lat": "minLat", "max_lat": "maxLat",
    "min_lon": "minLon", "max_lon": "maxLon", "visited_at": "visitedAt",
    "is_underground": "isUnderground", "is_archived": "isArchived",
    "verified_at": "verifiedAt", "created_at": "createdAt", "updated_at": "updatedAt",
}
ROUTE_KEYS = {"min_lat": "minLat", "max_lat": "maxLat", "min_lon": "minLon", "max_lon": "maxLon", "created_at": "createdAt", "updated_at": "updatedAt"}



def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def locked(method):
    @wraps(method)
    def call(self, *args, **kwargs):
        with self.lock:
            return method(self, *args, **kwargs)

    return call


def prepare_private_file(path):
    descriptor = os.open(path, os.O_CREAT | os.O_WRONLY, 0o600)
    os.close(descriptor)
    Path(path).chmod(0o600)


def number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError("Invalid number") from None
    if not math.isfinite(result):
        raise ValueError("Invalid number")

    return result


def stat(value, fallback=3):
    try:
        return min(5, max(0, math.floor(number(value) + 0.5)))
    except ValueError:
        return fallback


def date_value(value):
    if isinstance(value, str) and value.strip():
        return value.strip()

    return None


def geo_values(kind, payload):
    if kind != "territory":
        lat = number(payload.get("lat"))
        lon = number(payload.get("lon"))

        return {"lat": lat, "lon": lon, "min_lat": lat, "max_lat": lat, "min_lon": lon, "max_lon": lon, "polygon_json": None}
    raw_polygon = payload.get("polygon")
    if not isinstance(raw_polygon, list) or len(raw_polygon) < 3:
        raise ValueError("Territory requires at least 3 points")
    polygon = []
    for point in raw_polygon:
        if not isinstance(point, list) or len(point) < 2:
            raise ValueError("Invalid polygon point")
        polygon.append([number(point[0]), number(point[1])])
    area = cx = cy = 0
    for index, (lat, lon) in enumerate(polygon):
        next_lat, next_lon = polygon[(index + 1) % len(polygon)]
        cross = lon * next_lat - next_lon * lat
        area += cross
        cx += (lon + next_lon) * cross
        cy += (lat + next_lat) * cross
    if abs(area) > 1e-12:
        lat, lon = cy / (3 * area), cx / (3 * area)
    else:
        lat = sum(point[0] for point in polygon) / len(polygon)
        lon = sum(point[1] for point in polygon) / len(polygon)
    latitudes = [point[0] for point in polygon]
    longitudes = [point[1] for point in polygon]

    return {"lat": lat, "lon": lon, "min_lat": min(latitudes), "max_lat": max(latitudes), "min_lon": min(longitudes), "max_lon": max(longitudes), "polygon_json": json.dumps(polygon)}


def route_values(payload):
    raw_nodes = payload.get("nodes")
    raw_segments = payload.get("segments")
    if not isinstance(raw_nodes, list) or len(raw_nodes) < 2:
        raise ValueError("Route requires at least 2 points")
    if not isinstance(raw_segments, list) or not raw_segments:
        raise ValueError("Route requires at least 1 segment")
    nodes = []
    node_ids = set()
    for point in raw_nodes:
        if not isinstance(point, dict):
            raise ValueError("Invalid route point")
        node = {"id": number(point.get("id")), "lat": number(point.get("lat")), "lon": number(point.get("lon"))}
        node_ids.add(node["id"])
        nodes.append(node)
    segments = []
    for segment in raw_segments:
        if not isinstance(segment, dict):
            raise ValueError("Invalid route segment")
        start = number(segment.get("from"))
        end = number(segment.get("to"))
        if start not in node_ids or end not in node_ids or start == end:
            raise ValueError("Invalid route segment")
        segments.append({"from": start, "to": end, "typeId": str(segment.get("typeId") or "default").strip() or "default"})
    latitudes = [node["lat"] for node in nodes]
    longitudes = [node["lon"] for node in nodes]

    return {"nodes_json": json.dumps(nodes), "segments_json": json.dumps(segments), "min_lat": min(latitudes), "max_lat": max(latitudes), "min_lon": min(longitudes), "max_lon": max(longitudes)}


def photos_from_payload(payload):
    photos = []
    raw = payload.get("newPhotos") or []
    total = 0
    for photo in raw:
        if not isinstance(photo, dict) or not isinstance(photo.get("data"), str):
            raise ValueError("Invalid photo")
        encoded = photo["data"].split(",", 1)[-1]
        if len(encoded) > 12 * 1024 * 1024:
            raise ValueError("Photo is too large")
        try:
            data = base64.b64decode(encoded + "=" * (-len(encoded) % 4), validate=True)
        except ValueError:
            raise ValueError("Invalid photo data") from None
        mime = photo.get("mimeType")
        if not isinstance(mime, str) or mime not in IMAGE_TYPES or not check_image(mime, data):
            raise ValueError("Invalid image format")
        total += len(data)
        if not 0 < len(data) <= 8 * 1024 * 1024 or total > MAX_PHOTO_BYTES:
            raise ValueError("Photo is too large")
        photos.append((mime, data))

    return photos



class StalkDatabase:
    def __init__(self, db_path):
        self.db_path = str(db_path)
        self.lock = threading.RLock()
        self.open_database()


    def open_database(self):
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            prepare_private_file(self.db_path)
        self.db = sqlite3.connect(self.db_path, check_same_thread=False, timeout=30)
        self.db.row_factory = sqlite3.Row
        try:
            self.db.executescript(Path(__file__).with_name("schema.sql").read_text())
            self.migrate()
            max_mb = int(os.environ.get("STALKMAP_MAX_DB_MB", "2048"))
            if not 1 <= max_mb <= 65536:
                raise ValueError("Invalid database size limit")
            page_size = self.db.execute("PRAGMA page_size").fetchone()[0]
            current_pages = self.db.execute("PRAGMA page_count").fetchone()[0]
            max_pages = max(current_pages, max_mb * 1024 * 1024 // page_size)
            self.db.execute(f"PRAGMA max_page_count = {max_pages}")
            self.db.executescript("CREATE INDEX IF NOT EXISTS idx_items_user ON items(user_id, id); CREATE INDEX IF NOT EXISTS idx_routes_user ON routes(user_id, id);")
            with self.db:
                count = self.db.execute("SELECT count(*) FROM users").fetchone()[0]
                username = os.environ.get("STALKMAP_ADMIN_USER")
                password = os.environ.get("STALKMAP_ADMIN_PASSWORD")
                if count == 0 and username and password:
                    self.create_user(username, password, "admin")
                owner = self.db.execute("SELECT id FROM users ORDER BY id LIMIT 1").fetchone()
                if owner:
                    self.db.execute("UPDATE items SET user_id = ? WHERE user_id IS NULL", (owner[0],))
                    self.db.execute("UPDATE routes SET user_id = ? WHERE user_id IS NULL", (owner[0],))
            self.block_legacy_defaults()
            if self.db_path != ":memory:":
                Path(self.db_path).chmod(0o600)
                for suffix in ["-wal", "-shm"]:
                    sidecar = Path(self.db_path + suffix)
                    if sidecar.exists():
                        sidecar.chmod(0o600)
        except BaseException:
            self.db.close()
            raise


    def migrate(self):
        additions = {
            "users": {
                "role": "TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user'))",
                "requires_password_change": "INTEGER NOT NULL DEFAULT 0",
            },
            "routes": {"user_id": "INTEGER REFERENCES users(id) ON DELETE CASCADE"},
            "items": {
                "user_id": "INTEGER REFERENCES users(id) ON DELETE CASCADE",
                "is_underground": "INTEGER NOT NULL DEFAULT 0", "is_archived": "INTEGER NOT NULL DEFAULT 0",
                "azimuth": "REAL", "verified_at": "TEXT",
            },
        }
        with self.db:
            for table, columns in additions.items():
                existing = set()
                for column in self.db.execute(f"PRAGMA table_info({table})"):
                    existing.add(column["name"])
                for name, definition in columns.items():
                    if name not in existing:
                        self.db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
        sql = self.db.execute("SELECT sql FROM sqlite_master WHERE name = 'items'").fetchone()[0]
        if "BETWEEN 1 AND 5" not in sql and "'mark'" in sql:
            return
        self.db.execute("PRAGMA foreign_keys = OFF")
        try:
            with self.db:
                self.db.execute("BEGIN")
                schema = Path(__file__).with_name("schema.sql").read_text()
                start = schema.index("CREATE TABLE IF NOT EXISTS items (")
                end = schema.index(";", start)
                create_sql = schema[start:end].replace("IF NOT EXISTS items", "items_new")
                self.db.execute(create_sql)
                columns = []
                for row in self.db.execute("PRAGMA table_info(items_new)"):
                    columns.append(row["name"])
                names = ", ".join(columns)
                self.db.execute(f"INSERT INTO items_new ({names}) SELECT {names} FROM items")
                self.db.execute("DROP TABLE items")
                self.db.execute("ALTER TABLE items_new RENAME TO items")
                self.db.execute("CREATE INDEX idx_items_bbox ON items(min_lat, max_lat, min_lon, max_lon)")
        finally:
            self.db.execute("PRAGMA foreign_keys = ON")


    def block_legacy_defaults(self):
        name = "block_legacy_defaults_v1"
        if self.db.execute("SELECT 1 FROM security_migrations WHERE name = ?", (name,)).fetchone():
            return
        affected = []
        for user in self.db.execute("SELECT id, password_hash FROM users").fetchall():
            for password in LEGACY_DEFAULT_PASSWORDS:
                if verify_password(password, user["password_hash"]):
                    affected.append((user["id"], user["password_hash"]))
                    break
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if self.db.execute("SELECT 1 FROM security_migrations WHERE name = ?", (name,)).fetchone():
                return
            for user_id, stored_hash in affected:
                self.db.execute("UPDATE users SET requires_password_change = 1 WHERE id = ? AND password_hash = ?", (user_id, stored_hash))
            self.db.execute("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE requires_password_change = 1)")
            self.db.execute("INSERT INTO security_migrations(name) VALUES (?)", (name,))
        if affected:
            log.warning("Legacy default passwords require a password change (%s accounts)", len(affected))


    def map_item(self, row, photos):
        item = {}
        for key in row.keys():
            if key not in {"user_id", "polygon_json"}:
                item[ITEM_KEYS.get(key, key)] = row[key]
        item["polygon"] = json.loads(row["polygon_json"]) if row["polygon_json"] else None
        item["isUnderground"] = bool(item["isUnderground"])
        item["isArchived"] = bool(item["isArchived"])
        item["photoIds"] = photos

        return item


    def map_route(self, row):
        route = {}
        for key in row.keys():
            if key not in {"user_id", "nodes_json", "segments_json"}:
                route[ROUTE_KEYS.get(key, key)] = row[key]
        route["nodes"] = json.loads(row["nodes_json"])
        route["segments"] = json.loads(row["segments_json"])

        return route


    @locked
    def list_entries(self, kind, user_id, before=None):
        if kind not in {"items", "routes"}:
            raise ValueError("Invalid entry type")
        if before is None:
            before = 9007199254740991
        sql = f"SELECT * FROM {kind} WHERE user_id = ?"
        args = [user_id]
        if before is not None:
            sql += " AND id < ?"
            args.append(before)
        sql += " ORDER BY id DESC"
        if before is not None:
            sql += " LIMIT 200"
        rows = self.db.execute(sql, args).fetchall()
        photo_map = {}
        if kind == "items" and rows:
            photo_sql = "SELECT p.id, p.item_id FROM photos p JOIN items i ON i.id = p.item_id WHERE i.user_id = ? AND i.id >= ? AND i.id <= ? ORDER BY p.item_id, p.sort_order, p.id"
            for photo in self.db.execute(photo_sql, (user_id, rows[-1]["id"], rows[0]["id"])):
                photo_map.setdefault(photo["item_id"], []).append(photo["id"])
        entries = []
        page_bytes = 0
        last_id = None
        for row in rows:
            row_bytes = 512
            for value in row:
                if isinstance(value, str):
                    row_bytes += len(value.encode())
            if entries and page_bytes + row_bytes > 1024 * 1024:
                break
            page_bytes += row_bytes
            last_id = row["id"]
            if kind == "items":
                entries.append(self.map_item(row, photo_map.get(row["id"], [])))
            else:
                entries.append(self.map_route(row))
        result = {kind: entries}
        if before is not None:
            result["nextCursor"] = last_id if len(rows) == 200 or len(entries) < len(rows) else None

        return result


    def check_photo_budget(self, user_id, entry_id, payload, photos):
        old = []
        if entry_id is not None:
            old = self.db.execute("SELECT id, length(data) AS size FROM photos WHERE item_id = ?", (entry_id,)).fetchall()
        keep_ids = set()
        if isinstance(payload.get("keepPhotoIds"), list):
            for photo_id in payload["keepPhotoIds"]:
                keep_ids.add(int(photo_id))
        else:
            for photo in old:
                keep_ids.add(photo["id"])
        removed_bytes = 0
        kept_count = 0
        kept_bytes = 0
        for photo in old:
            if photo["id"] in keep_ids:
                kept_count += 1
                kept_bytes += photo["size"]
            else:
                removed_bytes += photo["size"]
        incoming = sum(len(data) for mime, data in photos)
        if kept_count + len(photos) > MAX_PHOTOS and kept_count + len(photos) > len(old):
            raise ValueError("Too many photos")
        old_bytes = kept_bytes + removed_bytes
        if kept_bytes + incoming > MAX_PHOTO_BYTES and kept_bytes + incoming > old_bytes:
            raise ValueError("Photo limit reached")
        used = self.db.execute("SELECT coalesce(sum(length(p.data)), 0) FROM photos p JOIN items i ON i.id = p.item_id WHERE i.user_id = ?", (user_id,)).fetchone()[0]
        if used - removed_bytes + incoming > MAX_USER_PHOTO_BYTES and incoming > removed_bytes:
            raise ValueError("Photo storage limit reached")


    @locked
    def get_entry(self, kind, entry_id, user_id):
        if kind not in {"items", "routes"}:
            raise ValueError("Invalid entry type")
        row = self.db.execute(f"SELECT * FROM {kind} WHERE id = ? AND user_id = ?", (entry_id, user_id)).fetchone()
        if not row:
            return None
        if kind == "routes":
            return self.map_route(row)
        photos = []
        for photo in self.db.execute("SELECT id FROM photos WHERE item_id = ? ORDER BY sort_order, id", (entry_id,)):
            photos.append(photo[0])

        return self.map_item(row, photos)


    def item_values(self, payload, existing=None):
        merged = dict(existing or {})
        merged.update(payload)
        if existing:
            for field in ["name", "categoryId", "security", "preservation", "interest", "polygon"]:
                if payload.get(field) is None:
                    merged[field] = existing.get(field)
        kind = merged.get("type")
        if existing:
            kind = existing["type"]
        if kind not in {"object", "territory", "mark"}:
            raise ValueError("Invalid item type")
        name = str(merged.get("name") or "").strip()
        if not name:
            raise ValueError("Name is required")
        values = geo_values(kind, merged)
        values.update({"type": kind, "name": name, "category_id": str(merged.get("categoryId") or "hub").strip() or "hub"})
        for field in ["security", "preservation", "interest"]:
            values[field] = stat(merged.get(field, 3))
        values["visited_at"] = date_value(merged.get("visitedAt"))
        values["verified_at"] = date_value(merged.get("verifiedAt"))
        values["description"] = str(merged.get("description") or "")
        values["is_underground"] = int(bool(merged.get("isUnderground")))
        values["is_archived"] = int(bool(merged.get("isArchived")))
        values["azimuth"] = None
        if merged.get("azimuth") not in (None, ""):
            try:
                values["azimuth"] = number(merged["azimuth"]) % 360
            except ValueError:
                pass
        values["updated_at"] = utc_now()

        return values


    @locked
    def save_entry(self, kind, payload, user_id, entry_id=None):
        validate_payload(kind, payload)
        existing = None
        if entry_id is not None:
            existing = self.get_entry(kind, entry_id, user_id)
            if not existing:
                return None
        if kind == "items":
            values = self.item_values(payload, existing)
            photos = photos_from_payload(payload)
        else:
            merged = dict(existing or {})
            merged.update(payload)
            if existing:
                for field in ["name", "nodes", "segments"]:
                    if payload.get(field) is None:
                        merged[field] = existing.get(field)
            name = str(merged.get("name") or "").strip()
            if not name:
                raise ValueError("Route name is required")
            values = route_values(merged)
            values.update({"name": name, "description": str(merged.get("description") or ""), "updated_at": utc_now()})
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if not existing:
                count = self.db.execute(f"SELECT count(*) FROM {kind} WHERE user_id = ?", (user_id,)).fetchone()[0]
                if count >= MAX_ENTRIES:
                    raise ValueError("Entry limit reached")
            if kind == "items":
                self.check_photo_budget(user_id, entry_id, payload, photos)
            if existing:
                assignments = ", ".join(f"{key} = ?" for key in values)
                args = [*values.values(), entry_id, user_id]
                self.db.execute(f"UPDATE {kind} SET {assignments} WHERE id = ? AND user_id = ?", args)
            else:
                values["user_id"] = user_id
                values["created_at"] = values["updated_at"]
                columns = ", ".join(values)
                placeholders = ", ".join("?" for key in values)
                cursor = self.db.execute(f"INSERT INTO {kind} ({columns}) VALUES ({placeholders})", list(values.values()))
                entry_id = cursor.lastrowid
            if kind == "items":
                keep = payload.get("keepPhotoIds")
                if existing and isinstance(keep, list):
                    keep_ids = set()
                    for photo_id in keep:
                        with contextlib.suppress(ValueError, TypeError):
                            keep_ids.add(int(photo_id))
                    for photo_id in existing["photoIds"]:
                        if photo_id not in keep_ids:
                            self.db.execute("DELETE FROM photos WHERE id = ? AND item_id = ?", (photo_id, entry_id))
                order = self.db.execute("SELECT coalesce(max(sort_order), -1) + 1 FROM photos WHERE item_id = ?", (entry_id,)).fetchone()[0]
                for offset, (mime, data) in enumerate(photos):
                    self.db.execute("INSERT INTO photos(item_id, sort_order, mime_type, data) VALUES (?, ?, ?, ?)", (entry_id, order + offset, mime, data))

        return self.get_entry(kind, entry_id, user_id)


    @locked
    def delete_entry(self, kind, entry_id, user_id):
        if kind not in {"items", "routes"}:
            raise ValueError("Invalid entry type")
        with self.db:
            cursor = self.db.execute(f"DELETE FROM {kind} WHERE id = ? AND user_id = ?", (entry_id, user_id))

        return cursor.rowcount > 0


    @locked
    def get_photo(self, photo_id, user_id=None):
        sql = "SELECT p.* FROM photos p JOIN items i ON i.id = p.item_id WHERE p.id = ?"
        args = [photo_id]
        if user_id is not None:
            sql += " AND i.user_id = ?"
            args.append(user_id)
        row = self.db.execute(sql, args).fetchone()
        if row:
            return dict(row)

        return None


    @locked
    def get_user(self, username):
        row = self.db.execute("SELECT * FROM users WHERE username = ?", (normalize_username(username),)).fetchone()
        if row:
            return dict(row)

        return None


    @locked
    def get_user_by_id(self, user_id):
        row = self.db.execute("SELECT id, username, role, created_at, requires_password_change FROM users WHERE id = ?", (user_id,)).fetchone()
        if row:
            return {"id": row["id"], "username": row["username"], "role": row["role"], "createdAt": row["created_at"], "passwordChangeRequired": bool(row["requires_password_change"])}

        return None


    @locked
    def list_users(self):
        users = []
        for row in self.db.execute("SELECT id FROM users ORDER BY id"):
            users.append(self.get_user_by_id(row[0]))

        return users


    @locked
    def create_user(self, username, password, role="user"):
        clean = normalize_username(username)
        if not clean:
            raise ValueError("Invalid username")
        if self.get_user(clean):
            raise ValueError("Username already exists")
        safe_role = "user"
        if role == "admin":
            safe_role = "admin"
        password_hash = hash_password(password)
        now = utc_now()
        with self.db:
            self.db.execute("INSERT INTO users(username, password_hash, role, created_at) VALUES (?, ?, ?, ?)", (clean, password_hash, safe_role, now))

        return {"username": clean, "role": safe_role, "createdAt": now}


    def authenticate_user(self, username, password):
        user = self.get_user(username)
        stored_hash = user["password_hash"] if user else None
        valid = verify_password(password, stored_hash)
        if not valid or not user or user["requires_password_change"] or password in BLOCKED_PASSWORDS:
            return None

        return {"id": user["id"], "username": user["username"], "role": user["role"], "password_hash": user["password_hash"]}


    @locked
    def create_session(self, user_id, expected_hash=None):
        current = self.db.execute("SELECT password_hash, requires_password_change FROM users WHERE id = ?", (user_id,)).fetchone()
        if not current or current["requires_password_change"] or expected_hash is not None and current[0] != expected_hash:
            return None
        token = secrets.token_hex(32)
        now = int(time.time() * 1000)
        expires = now + 30 * 24 * 60 * 60 * 1000
        with self.db:
            self.db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            self.db.execute("DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY expires_at DESC LIMIT -1 OFFSET 19)", (user_id,))
            self.db.execute("INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)", (token_hash(token), user_id, expires, utc_now()))

        return token


    @locked
    def get_session(self, token):
        if not isinstance(token, str) or len(token) != 64 or any(char not in "0123456789abcdef" for char in token):
            return None
        row = self.db.execute("SELECT s.*, u.username, u.role, u.requires_password_change FROM sessions s JOIN users u ON u.id = s.user_id WHERE token_hash = ?", (token_hash(token),)).fetchone()
        if not row:
            return None
        if row["requires_password_change"] or row["expires_at"] <= time.time() * 1000:
            self.delete_session(token)

            return None

        return {"userId": row["user_id"], "username": row["username"], "role": row["role"], "expiresAt": row["expires_at"]}


    @locked
    def delete_session(self, token):
        with self.db:
            self.db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))


    @locked
    def reserve_login(self, ip, username):
        now = int(time.time())
        ip_key = hashlib.sha256(ip.encode()).hexdigest()
        user_key = hashlib.sha256(username.casefold().encode(errors="replace")).hexdigest()
        buckets = [("global", 60, 60), ("ip:" + ip_key, 20, 300), ("user:" + user_key, 5, 300)]
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.db.execute("DELETE FROM auth_limits WHERE expires_at <= ?", (now,))
            retry = 0
            for key, limit, window in buckets:
                row = self.db.execute("SELECT expires_at, attempts FROM auth_limits WHERE key = ?", (key,)).fetchone()
                if row and row["attempts"] >= limit:
                    retry = max(retry, row["expires_at"] - now)
            if retry:
                return retry
            for key, limit, window in buckets:
                self.db.execute("INSERT INTO auth_limits(key, expires_at, attempts) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1", (key, now + window))

        return 0


    @locked
    def reset_login_user(self, username):
        key = "user:" + hashlib.sha256(username.casefold().encode(errors="replace")).hexdigest()
        with self.db:
            self.db.execute("DELETE FROM auth_limits WHERE key = ?", (key,))


    @locked
    def record_login(self, username, ip, success, reason=""):
        with self.db:
            self.db.execute("INSERT INTO login_logs(username, ip, success, reason, created_at) VALUES (?, ?, ?, ?, ?)", (str(username)[:64], str(ip)[:64], int(success), str(reason)[:64], utc_now()))
            self.db.execute("DELETE FROM login_logs WHERE id <= (SELECT coalesce(max(id), 0) - 10000 FROM login_logs)")


    @locked
    def list_login_logs(self, limit=20):
        logs = []
        for row in self.db.execute("SELECT * FROM login_logs ORDER BY id DESC LIMIT ?", (max(1, min(500, int(limit))),)):
            logs.append({"id": row["id"], "username": row["username"], "ip": row["ip"], "success": bool(row["success"]), "reason": row["reason"], "createdAt": row["created_at"]})

        return logs


    @locked
    def make_admin(self, username):
        with self.db:
            cursor = self.db.execute("UPDATE users SET role = 'admin' WHERE username = ?", (normalize_username(username),))

        return cursor.rowcount > 0


    @locked
    def delete_user(self, username):
        with self.db:
            cursor = self.db.execute("DELETE FROM users WHERE username = ?", (normalize_username(username),))

        return cursor.rowcount > 0


    @locked
    def rename_user(self, old_username, new_username):
        clean = normalize_username(new_username)
        if not clean:
            raise ValueError("Invalid username")
        with self.db:
            cursor = self.db.execute("UPDATE users SET username = ? WHERE username = ?", (clean, normalize_username(old_username)))
            if not cursor.rowcount:
                raise ValueError("User not found")

        return clean


    @locked
    def change_user_password(self, username, password):
        user = self.get_user(username)
        if not user:
            raise ValueError("User not found")
        password_hash = hash_password(password)
        with self.db:
            self.db.execute("UPDATE users SET password_hash = ?, requires_password_change = 0 WHERE id = ?", (password_hash, user["id"]))
            self.db.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))


    @locked
    def migrate_user_data(self, source, target):
        old = self.get_user(source)
        new = self.get_user(target)
        if not old or not new:
            raise ValueError("User not found")
        if old["id"] == new["id"]:
            return {"itemsMoved": 0, "routesMoved": 0}
        with self.db:
            items = self.db.execute("UPDATE items SET user_id = ? WHERE user_id = ?", (new["id"], old["id"])).rowcount
            routes = self.db.execute("UPDATE routes SET user_id = ? WHERE user_id = ?", (new["id"], old["id"])).rowcount

        return {"itemsMoved": items, "routesMoved": routes}


    @locked
    def clear_user_items(self, username):
        user = self.get_user(username)
        if not user:
            raise ValueError("User not found")
        with self.db:
            cursor = self.db.execute("DELETE FROM items WHERE user_id = ?", (user["id"],))

        return {"itemsDeleted": cursor.rowcount}


    def backup_path(self, target=None):
        directory = Path(os.environ.get("STALKMAP_BACKUP_DIR", str(Path.home() / "stalkmap-backups"))).expanduser().resolve()
        if not target:
            name = datetime.now().strftime("stalkmap-%Y-%m-%d_%H-%M-%S.db")

            return directory / name
        path = Path(target).expanduser()
        if len(path.parts) == 1:
            if path.suffix != ".db":
                path = path.with_suffix(".db")

            return directory / path

        return path.resolve()


    @locked
    def backup_database(self, target=None):
        destination = self.backup_path(target)
        if self.db_path != ":memory:" and destination.resolve() == Path(self.db_path).resolve():
            raise ValueError("Backup path matches the live database")
        destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        prepare_private_file(destination)
        with contextlib.closing(sqlite3.connect(destination)) as output:
            self.db.backup(output)
        destination.chmod(0o600)

        return {"path": str(destination), "sizeBytes": destination.stat().st_size}


    def list_backups(self):
        directory = self.backup_path().parent
        result = []
        if directory.exists():
            for path in directory.glob("*.db"):
                info = path.stat()
                result.append({"name": path.name, "path": str(path), "sizeBytes": info.st_size, "mtime": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat()})
        result.sort(key=lambda entry: entry["mtime"], reverse=True)

        return result


    @locked
    def restore_database(self, source):
        if self.db_path == ":memory:":
            raise ValueError("Cannot restore an in-memory database")
        source_path = self.backup_path(source)
        if not source_path.is_file():
            raise ValueError("Backup file not found")
        directory = Path(self.db_path).resolve().parent
        with tempfile.TemporaryDirectory(prefix="stalkmap-restore-", dir=directory) as work_dir:
            staged_path = Path(work_dir) / "staged.db"
            rollback_path = Path(work_dir) / "previous.db"
            with contextlib.closing(sqlite3.connect(source_path.as_uri() + "?mode=ro", uri=True)) as source_db:
                check = source_db.execute("PRAGMA integrity_check").fetchone()[0]
                if check != "ok":
                    raise ValueError("Backup data check failed")
                for table in ["items", "routes", "photos", "users", "sessions"]:
                    source_db.execute(f"SELECT * FROM {table} LIMIT 0")
                with contextlib.closing(sqlite3.connect(staged_path)) as output:
                    source_db.backup(output)
            staged = StalkDatabase(staged_path)
            try:
                if staged.db.execute("PRAGMA foreign_key_check").fetchall():
                    raise ValueError("Backup data check failed")
            finally:
                staged.close()
            with contextlib.closing(sqlite3.connect(rollback_path)) as output:
                self.db.backup(output)
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self.db.close()
            try:
                os.replace(staged_path, self.db_path)
                self.open_database()
            except BaseException:
                with contextlib.suppress(sqlite3.Error):
                    self.db.close()
                for suffix in ["-wal", "-shm"]:
                    Path(self.db_path + suffix).unlink(missing_ok=True)
                os.replace(rollback_path, self.db_path)
                self.open_database()
                raise

        return {"path": str(source_path), "sizeBytes": source_path.stat().st_size}


    @locked
    def close(self):
        self.db.close()
