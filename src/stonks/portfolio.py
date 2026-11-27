"""Carteira: posições, P&L, alocação e risco."""
from __future__ import annotations

import csv
import math
import re
from pathlib import Path

import numpy as np
import pandas as pd

from . import analytics
from .config import PORTFOLIO, PORTFOLIO_EXAMPLE

COLUMNS = ("ticker", "class", "qty", "avg_price", "currency")
CLASSES = {"acao", "etf", "crypto", "cash"}
CURRENCIES = {"BRL", "USDT"}
_TICKER = re.compile(r"[A-Z0-9.\-]{1,15}")


def read_positions(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig") as fh:
        rows = list(csv.DictReader(fh))
    return [_position(row, i) for i, row in enumerate(rows, 1)]


def load_positions() -> list[dict]:
    """portfolio.csv é a carteira do usuário; sem ele, usa o exemplo commitado."""
    return read_positions(PORTFOLIO if PORTFOLIO.exists() else PORTFOLIO_EXAMPLE)


def load_example() -> list[dict]:
    return read_positions(PORTFOLIO_EXAMPLE)


def source_name() -> str:
    return PORTFOLIO.name if PORTFOLIO.exists() else PORTFOLIO_EXAMPLE.name


def write_positions(rows: list[dict]) -> None:
    with PORTFOLIO.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow({**row, "qty": _csv_number(row["qty"]), "avg_price": _csv_number(row["avg_price"])})


def _csv_number(value: float) -> str:
    """Mantém o CSV editável à mão: 300 em vez de 300.0."""
    return f"{float(value):.10g}"


def normalize(rows) -> list[dict]:
    """Valida as linhas editadas no painel antes de gravar ou recalcular."""
    if not isinstance(rows, list) or not rows:
        raise ValueError("a carteira precisa de ao menos uma posição")
    out: list[dict] = []
    seen: set[str] = set()
    for i, row in enumerate(rows, 1):
        pos = _position(row, i)
        if pos["ticker"] in seen:
            raise ValueError(f"linha {i}: {pos['ticker']} aparece mais de uma vez")
        seen.add(pos["ticker"])
        out.append(pos)
    return out


def _position(row: dict, line: int) -> dict:
    if not isinstance(row, dict):
        raise ValueError(f"linha {line}: formato inválido")
    ticker = str(row.get("ticker") or "").strip().upper()
    if not _TICKER.fullmatch(ticker):
        raise ValueError(f"linha {line}: ticker inválido")
    klass = str(row.get("class") or "").strip().lower()
    if klass not in CLASSES:
        raise ValueError(f"linha {line}: classe deve ser uma de {', '.join(sorted(CLASSES))}")
    currency = str(row.get("currency") or "").strip().upper()
    if currency not in CURRENCIES:
        raise ValueError(f"linha {line}: moeda deve ser BRL ou USDT")
    return {
        "ticker": ticker,
        "class": klass,
        "qty": _number(row.get("qty"), f"linha {line}: quantidade inválida"),
        "avg_price": _number(row.get("avg_price"), f"linha {line}: preço médio inválido"),
        "currency": currency,
    }


def _number(value, message: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(message) from None
    if not math.isfinite(number) or number < 0:
        raise ValueError(message)
    return number


def build(rows: list[dict], market: dict, ptax: float, returns: dict[str, pd.Series]) -> dict:
    positions = []
    series = {}
    for row in rows:
        ticker = row["ticker"]
        m = market.get(ticker)
        if m is None:
            continue
        fx = ptax if row["currency"] == "USDT" else 1.0
        price_brl = m["price_brl"]
        value = row["qty"] * price_brl
        cost = row["qty"] * row["avg_price"] * fx
        pnl = value - cost
        day_pct = m.get("day_change", 0.0)
        day_pnl = value - value / (1 + day_pct / 100) if day_pct != -100 else 0.0

        positions.append({
            "ticker": ticker,
            "name": m["name"],
            "class": row["class"],
            "qty": row["qty"],
            "avg_price": row["avg_price"],
            "currency": row["currency"],
            "price": m["price"],
            "price_brl": round(price_brl, 2),
            "value_brl": round(value, 2),
            "cost_brl": round(cost, 2),
            "pnl_brl": round(pnl, 2),
            "pnl_pct": round(pnl / cost * 100, 2) if cost else 0.0,
            "day_pct": round(day_pct, 2),
            "day_pnl_brl": round(day_pnl, 2),
            "spark": m.get("spark", []),
        })

        if ticker in returns:
            series[ticker] = returns[ticker]
        elif row["class"] == "cash":
            series[ticker] = None  # cash rende zero neste modelo

    total_value = sum(p["value_brl"] for p in positions)
    total_cost = sum(p["cost_brl"] for p in positions)
    for p in positions:
        p["weight"] = round(p["value_brl"] / total_value * 100, 1) if total_value else 0.0

    port_returns = _portfolio_returns(positions, series)
    risk = _risk(port_returns, positions, total_value)
    # scenarios() espera uma série de preços: usa o equity sintético da carteira.
    equity = (1.0 + port_returns.fillna(0.0)).cumprod()

    allocation = _allocation(positions, "class")
    by_asset = _allocation(positions, "ticker")
    currency = _allocation(positions, "currency")
    crypto_weight = sum(p["weight"] for p in positions if p["class"] == "crypto")
    usd_linked = sum(p["weight"] for p in positions if p["class"] == "crypto" or p["ticker"] in {"IVVB11", "GOLD11"})

    return {
        "positions": sorted(positions, key=lambda p: -p["value_brl"]),
        "totals": {
            "value_brl": round(total_value, 2),
            "cost_brl": round(total_cost, 2),
            "pnl_brl": round(total_value - total_cost, 2),
            "pnl_pct": round((total_value / total_cost - 1) * 100, 2) if total_cost else 0.0,
            "day_pnl_brl": round(sum(p["day_pnl_brl"] for p in positions), 2),
            "invested_weight": round(100 - next((p["weight"] for p in positions if p["class"] == "cash"), 0), 1),
        },
        "risk": risk,
        "allocation": allocation,
        "breakdown": _breakdown(positions),
        "by_asset": by_asset,
        "currency": currency,
        "exposure": {"crypto": round(crypto_weight, 1), "usd_linked": round(usd_linked, 1)},
        "scenarios": analytics.horizon_cards(analytics.scenarios(equity), total_value),
    }


def _portfolio_returns(positions: list[dict], series: dict[str, pd.Series]) -> pd.Series:
    frame = {}
    weights = {}
    for p in positions:
        ticker = p["ticker"]
        ret = series.get(ticker)
        if ret is not None and not ret.empty:
            frame[ticker] = ret
        else:
            frame[ticker] = None  # preenchido depois, alinhado ao índice comum
        weights[ticker] = p["weight"] / 100

    df = pd.DataFrame({k: v for k, v in frame.items() if v is not None})
    if df.empty:
        return pd.Series([0.0])
    df = df.dropna()
    # Caixa rende zero e não entra na matriz: o peso restante já reduz a vol total.
    return (df * pd.Series({k: weights[k] for k in df.columns})).sum(axis=1)


def _risk(port_returns: pd.Series, positions: list[dict], total_value: float) -> dict:
    rets = port_returns.dropna()
    if len(rets) < 2:
        return {}
    equity = (1 + rets).cumprod()
    dd = (equity / equity.cummax() - 1).min() * 100
    var95 = float(np.percentile(rets, 5))
    weights = np.array([p["weight"] / 100 for p in positions])
    return {
        "vol_annual": round(float(rets.std()) * np.sqrt(252) * 100, 1),
        "max_drawdown": round(float(dd), 1),
        "var95_1d_pct": round(var95 * 100, 2),
        "var95_1d_brl": round(var95 * total_value, 2),
        "hhi": round(float((weights ** 2).sum()), 3),
        "concentration": _concentration(float((weights ** 2).sum())),
    }


def _concentration(hhi: float) -> str:
    if hhi > 0.4:
        return "Alta"
    if hhi > 0.22:
        return "Moderada"
    return "Baixa"


def _breakdown(positions: list[dict]) -> list[dict]:
    """Agrega valor, custo e P&L por classe para o resumo da carteira."""
    groups: dict[str, dict] = {}
    for p in positions:
        g = groups.setdefault(p["class"], {"value": 0.0, "cost": 0.0})
        g["value"] += p["value_brl"]
        g["cost"] += p["cost_brl"]
    total = sum(g["value"] for g in groups.values()) or 1
    name_by_class = {"acao": "Ações", "etf": "ETFs", "crypto": "Cripto", "cash": "Caixa"}
    return [
        {
            "class": klass,
            "label": name_by_class.get(klass, klass),
            "value": round(g["value"], 2),
            "cost": round(g["cost"], 2),
            "weight": round(g["value"] / total * 100, 1),
            "pnl_brl": round(g["value"] - g["cost"], 2),
            "pnl_pct": round((g["value"] / g["cost"] - 1) * 100, 2) if g["cost"] else 0.0,
        }
        for klass, g in sorted(groups.items(), key=lambda kv: -kv[1]["value"])
    ]


def _allocation(positions: list[dict], key: str) -> list[dict]:
    totals: dict[str, float] = {}
    for p in positions:
        label = p[key] if key != "class" else p["class"]
        totals[label] = totals.get(label, 0.0) + p["value_brl"]
    total = sum(totals.values()) or 1
    name_by_class = {"acao": "Ações", "etf": "ETFs", "crypto": "Cripto", "cash": "Caixa"}
    return [
        {
            "label": name_by_class.get(label, label) if key == "class" else label,
            "value": round(value, 2),
            "weight": round(value / total * 100, 1),
        }
        for label, value in sorted(totals.items(), key=lambda kv: -kv[1])
    ]
