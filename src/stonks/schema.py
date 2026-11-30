"""Contrato do payload de `web/data.json`.

Os TypedDicts documentam o formato consumido pelo front; `check()` garante as
chaves de topo e troca NaN/Infinity por `null`: JSON não representa esses
números e o `JSON.parse` do navegador recusaria o arquivo inteiro.
"""
from __future__ import annotations

import math
import numbers
from typing import Any, TypedDict

TOP_LEVEL = (
    "generated_at",
    "source",
    "meta",
    "horizons",
    "logos",
    "portfolio",
    "binance",
    "ai",
    "assets",
    "scan",
)


class Meta(TypedDict):
    ptax: float
    selic: float
    fear_greed: int
    fear_greed_label: str
    universe: int


class Excluded(TypedDict):
    """Posição fora do P&L porque a cotação ao vivo falhou e caiu no simulado."""

    ticker: str
    name: str
    reason: str


class Payload(TypedDict):
    generated_at: str
    source: str
    meta: Meta
    horizons: list[int]
    logos: dict[str, str]
    portfolio: dict
    binance: dict | None
    ai: dict
    assets: dict[str, dict]
    scan: list[dict]


def check(payload: dict) -> dict:
    """Valida o contrato mínimo e devolve uma cópia sem números não-finitos."""
    missing = [key for key in TOP_LEVEL if key not in payload]
    if missing:
        raise ValueError(f"payload sem {', '.join(missing)}")
    return _sanitize(payload)


def _sanitize(value: Any) -> Any:
    # `numbers.Real` cobre floats do numpy, que json.dumps não serializa.
    if isinstance(value, numbers.Real) and not isinstance(value, bool):
        if not math.isfinite(value):
            return None
        return value if isinstance(value, (int, float)) else float(value)
    if isinstance(value, dict):
        return {key: _sanitize(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_sanitize(item) for item in value]
    return value
