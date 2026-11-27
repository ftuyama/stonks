from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
WEB = ROOT / "web"
CACHE = DATA / "cache"
PORTFOLIO = DATA / "portfolio.csv"
PORTFOLIO_EXAMPLE = DATA / "portfolio.example.csv"


def load_env() -> None:
    """Lê .env sem depender de python-dotenv."""
    path = ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip())
