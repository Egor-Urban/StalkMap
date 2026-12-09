# ./backend/validation.py

import math
from datetime import date

MAX_POINTS = 2000
MAX_SEGMENTS = 4000
MAX_PHOTOS = 20
MAX_PHOTO_BYTES = 16 * 1024 * 1024
MAX_USER_PHOTO_BYTES = 512 * 1024 * 1024
MAX_ENTRIES = 20000
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}



def finite_number(value):
    if isinstance(value, bool):
        raise ValueError("Invalid number")
    try:
        result = float(value)
    except (ValueError, TypeError, OverflowError):
        raise ValueError("Invalid number") from None
    if not math.isfinite(result):
        raise ValueError("Invalid number")

    return result


def check_coordinates(lat, lon):
    if not -90 <= finite_number(lat) <= 90 or not -180 <= finite_number(lon) <= 180:
        raise ValueError("Coordinates are out of range")


def check_text(payload, key, limit):
    value = payload.get(key)
    if value is not None:
        if not isinstance(value, str) or len(value) > limit or "\0" in value:
            raise ValueError(f"Invalid {key}")
        try:
            value.encode()
        except UnicodeError:
            raise ValueError(f"Invalid {key}") from None


def check_image(mime, data):
    if mime == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if mime == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if mime == "image/gif":
        return data.startswith((b"GIF87a", b"GIF89a"))
    if mime == "image/webp":
        return data.startswith(b"RIFF") and data[8:12] == b"WEBP"

    return False


def validate_payload(kind, payload):
    if kind not in {"items", "routes"} or not isinstance(payload, dict):
        raise ValueError("Invalid entry")
    if kind == "items" and "type" in payload and payload["type"] not in ("object", "territory", "mark"):
        raise ValueError("Invalid item type")
    for key, limit in [("name", 120), ("description", 20000), ("categoryId", 64)]:
        check_text(payload, key, limit)
    for key in ["visitedAt", "verifiedAt"]:
        value = payload.get(key)
        if value not in (None, ""):
            if not isinstance(value, str) or len(value) != 10:
                raise ValueError("Invalid date")
            try:
                date.fromisoformat(value)
            except ValueError:
                raise ValueError("Invalid date") from None
    for key in ["isUnderground", "isArchived"]:
        if key in payload and not isinstance(payload[key], bool):
            raise ValueError(f"Invalid {key}")
    for key in ["security", "preservation", "interest", "azimuth"]:
        if payload.get(key) not in (None, ""):
            finite_number(payload[key])
    if "lat" in payload or "lon" in payload:
        if "lat" in payload:
            lat = finite_number(payload["lat"])
            if not -90 <= lat <= 90:
                raise ValueError("Coordinates are out of range")
        if "lon" in payload:
            lon = finite_number(payload["lon"])
            if not -180 <= lon <= 180:
                raise ValueError("Coordinates are out of range")
    polygon = payload.get("polygon")
    if polygon is not None:
        if not isinstance(polygon, list) or not 3 <= len(polygon) <= MAX_POINTS:
            raise ValueError("Invalid polygon size")
        for point in polygon:
            if not isinstance(point, list) or len(point) != 2:
                raise ValueError("Invalid polygon point")
            check_coordinates(*point)
    nodes = payload.get("nodes")
    if nodes is not None:
        if not isinstance(nodes, list) or not 2 <= len(nodes) <= MAX_POINTS:
            raise ValueError("Invalid route size")
        node_ids = set()
        for node in nodes:
            if not isinstance(node, dict):
                raise ValueError("Invalid route point")
            check_coordinates(node.get("lat"), node.get("lon"))
            node_id = finite_number(node.get("id"))
            if not node_id.is_integer() or not 0 <= node_id <= 9007199254740991 or node_id in node_ids:
                raise ValueError("Invalid route point id")
            node_ids.add(node_id)
    segments = payload.get("segments")
    if segments is not None:
        if not isinstance(segments, list) or not 1 <= len(segments) <= MAX_SEGMENTS:
            raise ValueError("Invalid route segment count")
        for segment in segments:
            if not isinstance(segment, dict):
                raise ValueError("Invalid route segment")
            finite_number(segment.get("from"))
            finite_number(segment.get("to"))
            check_text(segment, "typeId", 64)
    photos = payload.get("newPhotos")
    if photos is not None and (not isinstance(photos, list) or len(photos) > MAX_PHOTOS):
        raise ValueError("Too many photos")
    keep = payload.get("keepPhotoIds")
    if keep is not None:
        if not isinstance(keep, list) or len(keep) > 1000:
            raise ValueError("Invalid photo list")
        for photo_id in keep:
            value = finite_number(photo_id)
            if not value.is_integer() or not 0 < value <= 9007199254740991:
                raise ValueError("Invalid photo id")
