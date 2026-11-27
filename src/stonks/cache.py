"""Cache local em JSON, com TTL. Simples o bastante para inspecionar à mão."""
from __future__ import annotations

import json
import time

from .config import CACHE


def _path(key: str):
    CACHE.mkdir(parents=True, exist_ok=True)
    safe = key.replace("/", "_").replace(":", "_")
    return CACHE / f"{safe}.json"


def read(key: str, ttl: int) -> dict | None:
    path = _path(key)
    if not path.exists():
        return None
    if time.time() - path.stat().st_mtime > ttl:
        return None
    try:
        return json.loads(path.read_text())
    except json.JSONDecodeError:
        return None


def write(key: str, payload: dict) -> None:
    _path(key).write_text(json.dumps(payload, separators=(",", ":")))
