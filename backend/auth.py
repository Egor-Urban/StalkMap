# ./backend/auth.py

import hashlib
import hmac
import secrets

MAX_PASSWORD_LENGTH = 256
LEGACY_DEFAULT_PASSWORDS = (
    "12345678",
    "Flail_Calibrate_Mace_Egging_Stratus_Observant_Overstuff_Wired_Stainless_Overwrite",
)
BLOCKED_PASSWORDS = {
    "12345678", "123456789", "1234567890", "123456789012", "password", "password123",
    "password1234", "qwerty123456",
    "Flail_Calibrate_Mace_Egging_Stratus_Observant_Overstuff_Wired_Stainless_Overwrite",
}



def hash_password(password):
    if not isinstance(password, str) or not 12 <= len(password) <= MAX_PASSWORD_LENGTH or password in BLOCKED_PASSWORDS:
        raise ValueError("Invalid password")
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64)

    return f"scrypt$16384$8$1${salt}${derived.hex()}"


def verify_password(password, stored_hash):
    valid = isinstance(password, str) and 1 <= len(password) <= MAX_PASSWORD_LENGTH
    encoded = stored_hash or DUMMY_HASH
    if not isinstance(encoded, str) or len(encoded) > 256:
        encoded = DUMMY_HASH
        valid = False
    try:
        kind, n, r, p, salt, expected_hex = encoded.split("$")
        if len(expected_hex) != 128 or len(salt) != 32:
            return False
        expected = bytes.fromhex(expected_hex)
        if kind != "scrypt" or int(n) != 16384 or int(r) != 8 or int(p) != 1 or len(expected) != 64:
            return False
        candidate = "x"
        if valid:
            candidate = password
        try:
            candidate_bytes = candidate.encode()
        except UnicodeError:
            candidate_bytes = b"x"
            valid = False
        actual = hashlib.scrypt(candidate_bytes, salt=salt.encode(), n=int(n), r=int(r), p=int(p), dklen=len(expected))
    except (ValueError, TypeError):
        return False

    return valid and bool(stored_hash) and hmac.compare_digest(actual, expected)


def normalize_username(username):
    if not isinstance(username, str):
        return ""
    clean = username.strip()
    if not 1 <= len(clean) <= 64 or any(ord(char) < 32 or ord(char) == 127 for char in clean):
        return ""

    return clean


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()



DUMMY_HASH = hash_password("dummy-password-for-constant-time-verification")
