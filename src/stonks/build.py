"""Monta o web/data.json que alimenta a página."""
from __future__ import annotations

import csv
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pandas as pd

from . import analytics, portfolio, sources
from .config import DATA, WEB, load_env


def load_universe() -> list[dict]:
    with (DATA / "universe.csv").open() as fh:
        return [{"ticker": r["ticker"], "class": r["class"], "name": r["name"]} for r in csv.DictReader(fh)]


def _fetch_candles(tickers: list[str], source: str, classes: dict[str, str]) -> dict[str, pd.DataFrame]:
    """Busca os candles em paralelo: no modo live cada ticker é uma requisição HTTP."""
    with ThreadPoolExecutor(max_workers=8) as pool:
        return dict(zip(tickers, pool.map(lambda t: sources.candles(t, source, klass=classes.get(t)), tickers)))


def _fetch_intraday(tickers: list[str], source: str) -> dict[str, pd.DataFrame]:
    with ThreadPoolExecutor(max_workers=8) as pool:
        return dict(zip(tickers, pool.map(lambda t: sources.intraday(t, source), tickers)))


def build(source: str = "mock", positions: list[dict] | None = None) -> dict:
    load_env()
    universe = load_universe()
    positions = portfolio.load_positions() if positions is None else positions
    meta = sources.meta(source)

    tickers: list[str] = []
    for item in [*positions, *universe]:
        if item["ticker"] not in tickers and item["class"] != "cash":
            tickers.append(item["ticker"])

    names = {item["ticker"]: item["name"] for item in [*positions, *universe] if item.get("name")}
    classes = {item["ticker"]: item["class"] for item in [*universe, *positions]}
    equity_tickers = [t for t in tickers if classes.get(t) != "moeda"]

    frames = _fetch_candles(tickers, source, classes)
    intraday = _fetch_intraday(equity_tickers, source)
    etf_tickers = {item["ticker"] for item in universe if item["class"] == "etf"}
    funds = sources.fundamentals(
        [t for t in equity_tickers if not sources.is_crypto(t)], source, etf_tickers
    )

    market: dict[str, dict] = {}
    returns: dict[str, pd.Series] = {}
    for t in tickers:
        df = frames[t]
        close = df["close"]
        price = float(close.iloc[-1])
        is_crypto = sources.is_crypto(t)
        market[t] = {
            "price": _price(price),
            "price_brl": price * meta["ptax"] if is_crypto else price,
            "day_change": round(float(close.iloc[-1] / close.iloc[-2] - 1) * 100, 2),
            "spark": [_price(float(v)) for v in close.tail(60)],
        }
        returns[t] = close.pct_change()

    for t in tickers:
        market[t]["name"] = names.get(t, t)
        market[t]["class"] = classes.get(t, "acao")

    for row in positions:
        if row["class"] == "cash":
            market[row["ticker"]] = {
                "price": 1.0,
                "price_brl": meta["ptax"] if row["currency"] == "USDT" else 1.0,
                "day_change": 0.0,
                "spark": [],
                "name": "Caixa (USDT)" if row["currency"] == "USDT" else "Caixa",
                "class": "cash",
            }

    wallet = portfolio.build(positions, market, meta["ptax"], returns)
    account = (
        sources.binance_account(meta["ptax"])
        if source == "live"
        else {
            "ok": False,
            "configured": False,
            "assets": [],
            "reason": "A conta Binance é lida apenas no modo ao vivo (--live).",
        }
    )
    assets = {}
    for t in tickers:
        df = frames[t]
        fund = funds.get(t)
        m = analytics.metrics(df)
        scen = analytics.scenarios(df["close"])
        assets[t] = {
            "ticker": t,
            "name": market[t]["name"],
            "class": classes.get(t, "acao"),
            "currency": "US$" if sources.is_crypto(t) else "R$",
            "price": m["price"],
            "price_brl": round(market[t]["price_brl"], 2),
            "metrics": m,
            "fundamentals": fund,
            "fundamentals_reason": None if fund else _reason(t, source, classes.get(t, "acao")),
            "fundamental_analysis": analytics.fundamental_analysis(fund, meta["selic"]),
            "score": analytics.score(m, fund),
            "scenarios": analytics.horizon_cards(scen, m["price"]),
            "candles": _candles(df),
            "candles_h": _candles_intraday(intraday[t]) if t in intraday else [],
        }

    scan = []
    for item in universe:
        t = item["ticker"]
        if t not in frames:
            continue
        m = analytics.metrics(frames[t])
        fund = funds.get(t)
        sc = analytics.score(m, fund)
        scan.append({
            "ticker": t,
            "name": item["name"],
            "class": item["class"],
            "price": m["price"],
            "currency": "US$" if sources.is_crypto(t) else "R$",
            "day_change": m["day_change"],
            "ret_7d": m["ret_7d"],
            "ret_30d": m["ret_30d"],
            "ret_90d": m["ret_90d"],
            "ret_365d": m["ret_365d"],
            "spark": market[t]["spark"],
            "trend": m["trend"],
            "rsi": m["rsi"],
            "vol90": m["vol90"],
            "dd_from_high": m["dd_from_high"],
            "above_sma200": m["price"] > m["sma200"],
            "pl": fund.get("pl") if fund else None,
            "dy": fund.get("dy") if fund else None,
            "roe": fund.get("roe") if fund else None,
            "score": sc["total"],
            "score_label": sc["label"],
        })
    scan.sort(key=lambda a: -a["score"])

    notices = []
    if source == "mock":
        notices.append("Dados simulados: séries geradas localmente, sem valor de mercado.")
    else:
        fund_data = [f for f in funds.values() if f and any(v is not None for v in f.values())]
        if not fund_data:
            notices.append("Fundamentos indisponíveis: defina BRAPI_TOKEN no .env.")
        elif not any(f.get("dy") is not None for f in fund_data):
            notices.append(
                "Fundamentos parciais: o plano gratuito da brapi expõe só P/L; "
                "P/VP, DY e ROE ficam fora do score."
            )

    return {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "source": source,
        "meta": {
            "ptax": meta["ptax"],
            "selic": meta["selic"],
            "fear_greed": meta["fear_greed"],
            "fear_greed_label": meta["fear_greed_label"],
            "universe": len(scan),
            "notices": notices,
        },
        "horizons": list(analytics.HORIZONS),
        "logos": _logos(),
        "portfolio": wallet,
        "binance": account,
        "assets": assets,
        "scan": scan,
    }


def write(payload: dict) -> None:
    """Separa séries e candles: só a aba Ativos precisa deles, e são ~75% do peso."""
    WEB.mkdir(parents=True, exist_ok=True)
    heavy = ("candles", "candles_h")
    assets = {
        t: {k: v for k, v in a.items() if k not in heavy}
        for t, a in payload["assets"].items()
    }
    series = {
        t: {k: a[k] for k in heavy if k in a}
        for t, a in payload["assets"].items()
    }
    core = {**payload, "assets": assets}
    (WEB / "data.json").write_text(json.dumps(core, separators=(",", ":"), ensure_ascii=False))
    (WEB / "series.json").write_text(json.dumps(series, separators=(",", ":"), ensure_ascii=False))


def _logos() -> dict[str, str]:
    """Logos locais opcionais em web/logos/<TICKER>.(png|svg|jpg|webp)."""
    folder = WEB / "logos"
    if not folder.is_dir():
        return {}
    exts = {".png", ".svg", ".jpg", ".jpeg", ".webp"}
    return {
        path.stem.upper(): f"logos/{path.name}"
        for path in sorted(folder.iterdir())
        if path.is_file() and path.suffix.lower() in exts
    }


def _reason(ticker: str, source: str, klass: str) -> str:
    if sources.is_crypto(ticker):
        return "Cripto não tem fundamentos de empresa: análise por preço, tendência e cenários."
    if klass == "moeda":
        return "Câmbio não tem fundamentos de empresa: análise por preço, tendência e cenários."
    if klass == "etf":
        return "ETF não tem fundamentos de empresa: análise por preço, indexador e cenários."
    if source == "mock":
        return "Sem dados de fundamentos para este ticker no conjunto simulado."
    return "Fundamentos não retornados pelo provedor."


def _price(value: float) -> float:
    """Câmbio e cripto baratas precisam de mais casas que R$ 0,01."""
    return round(value, 4 if abs(value) < 1 else 2)


def _candles(df: pd.DataFrame) -> list[list]:
    return [
        [d.strftime("%Y-%m-%d"), r.open, r.high, r.low, r.close, round(float(r.volume), 0)]
        for d, r in df.iterrows()
    ]


def _candles_intraday(df: pd.DataFrame) -> list[list]:
    return [
        [d.strftime("%Y-%m-%d %H:%M"), r.open, r.high, r.low, r.close, round(float(r.volume), 0)]
        for d, r in df.iterrows()
    ]
