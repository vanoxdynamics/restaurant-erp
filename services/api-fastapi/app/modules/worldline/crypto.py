"""
AES for Worldline's aggregator APIs. The body travels as URL-encoded base64 of the AES output; the key is shared by
Worldline at onboarding. Their document does not name the mode, so it is a setting (WORLDLINE_AGG_AES_MODE).
"""

import base64
import os
import re
from urllib.parse import unquote

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from app.core.config import settings


class CryptoError(ValueError):
    pass


def _key() -> bytes:
    raw = settings.WORLDLINE_AGG_AES_KEY
    return bytes.fromhex(raw) if re.fullmatch(r"[0-9a-fA-F]{32}|[0-9a-fA-F]{48}|[0-9a-fA-F]{64}", raw) else raw.encode()


def configured() -> bool:
    return bool(settings.WORLDLINE_AGG_AES_KEY and settings.WORLDLINE_AGG_AES_MODE)


def _cipher(iv: bytes | None):
    mode = settings.WORLDLINE_AGG_AES_MODE
    return Cipher(algorithms.AES(_key()), modes.ECB() if mode == "ecb" else modes.CBC(iv))


def decrypt(data: str) -> str:
    try:
        raw = base64.b64decode(unquote(data.strip()), validate=True)
        iv = raw[:16] if settings.WORLDLINE_AGG_AES_MODE == "cbc" else bytes(16)
        if settings.WORLDLINE_AGG_AES_MODE == "cbc":
            raw = raw[16:]
        d = _cipher(iv).decryptor()
        padded = d.update(raw) + d.finalize()
        u = padding.PKCS7(128).unpadder()
        return (u.update(padded) + u.finalize()).decode("utf-8")
    except Exception as exc:  # wrong key, mode or garbage all look alike, and the reason helps nobody outside
        raise CryptoError("could not decrypt") from exc


def encrypt(text: str) -> str:
    """The inverse, used by tests and by the status check call."""
    iv = os.urandom(16) if settings.WORLDLINE_AGG_AES_MODE == "cbc" else bytes(16)
    p = padding.PKCS7(128).padder()
    e = _cipher(iv).encryptor()
    out = e.update(p.update(text.encode()) + p.finalize()) + e.finalize()
    return base64.b64encode((iv + out) if settings.WORLDLINE_AGG_AES_MODE == "cbc" else out).decode()
