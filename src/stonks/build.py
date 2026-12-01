"""Monta o web/data.json que alimenta a página."""
from __future__ import annotations

import csv
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime

import pandas as pd

from . import analytics, narrative, portfolio, schema, signals, sources
from .config import DATA, WEB, load_env


def load_universe() -> list[dict]:
    with (DATA / "universe.csv").open() as fh:
        return [{"ticker": r["ticker"], "class": r["class"], "name": r["name"]} for r in csv.DictReader(fh)]


def _fetch_candles(
    tickers: list[str], source: str, classes: dict[str, str], report=None
) -> dict[str, pd.DataFrame]:
    """Busca os candles em paralelo: no modo live cada ticker é uma requisição HTTP."""
    frames: dict[str, pd.DataFrame] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {
            pool.submit(sources.candles, t, source, klass=classes.get(t)): t for t in tickers
        }
        for done, future in enumerate(as_completed(futures), 1):
            frames[futures[future]] = future.result()
            if report:
                report("cotações", done, len(tickers))
    return {t: frames[t] for t in tickers}


def build(
    source: str = "mock",
    positions: list[dict] | None = None,
    progress=None,
    profile: str = portfolio.DEFAULT_PROFILE,
    use_llm: bool = False,
    with_binance: bool = True,
) -> schema.Payload:
    """Monta o payload. `progress(fase, feito, total)` alimenta o loader do terminal."""
    report = progress or (lambda _phase, _done, _total: None)
    load_env()
    universe = load_universe()
    report("universo", len(universe), len(universe))
    positions = portfolio.load_positions() if positions is None else positions

    tickers: list[str] = []
    for item in [*positions, *universe]:
        if item["ticker"] not in tickers and item["class"] != "cash":
            tickers.append(item["ticker"])

    names = {item["ticker"]: item["name"] for item in [*positions, *universe] if item.get("name")}
    classes = {item["ticker"]: item["class"] for item in [*universe, *positions]}
    equity_tickers = [t for t in tickers if classes.get(t) != "moeda"]

    # PTAX e Fear & Greed não dependem das cotações: buscam junto com elas.
    with ThreadPoolExecutor(max_workers=1) as pool:
        meta_pending = pool.submit(sources.meta, source)
        frames = _fetch_candles(tickers, source, classes, report)
        meta = meta_pending.result()
    etf_tickers = {item["ticker"] for item in universe if item["class"] == "etf"}
    fund_tickers = [t for t in equity_tickers if not sources.is_crypto(t)]
    funds = sources.fundamentals(
        fund_tickers,
        source,
        etf_tickers,
        on_done=lambda done, total: report("fundamentos", done, total),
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
            "synthetic": bool(df.attrs.get("synthetic")),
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
    if source != "live":
        account = sources.binance_offline()
    elif with_binance:
        report("binance", 0, 0)
        account = sources.binance_account(meta["ptax"])
    else:
        # A API assinada é lenta: o `serve` a lê em segundo plano e a aba busca
        # o resultado em /api/binance, sem segurar o resto do painel.
        account = sources.binance_pending()
    assets = {}
    held = {p["ticker"]: p for p in wallet["positions"]}
    signals_by_ticker: dict[str, dict] = {}
    for i, t in enumerate(tickers, 1):
        df = frames[t]
        fund = funds.get(t)
        m = analytics.metrics(df)
        scen = analytics.scenarios(df["close"])
        cards = analytics.horizon_cards(scen, m["price"])
        sc = analytics.score(m, fund)
        fa = analytics.fundamental_analysis(fund, meta["selic"])
        sig = signals.asset_signal(
            metrics=m,
            score=sc,
            fundamentals=fund,
            analysis=fa,
            scenarios=cards,
            klass=classes.get(t, "acao"),
            position=held.get(t),
            profile=profile,
        )
        signals_by_ticker[t] = sig
        assets[t] = {
            "ticker": t,
            "name": market[t]["name"],
            "class": classes.get(t, "acao"),
            "currency": "US$" if sources.is_crypto(t) else "R$",
            # A fonte de cripto negocia em USDT; o painel converte para BRL pela PTAX.
            "price_unit": "USDT" if sources.is_crypto(t) else "R$",
            "price": m["price"],
            "price_brl": round(market[t]["price_brl"], 2),
            "metrics": m,
            "fundamentals": fund,
            "fundamentals_reason": None if fund else _reason(t, source, classes.get(t, "acao")),
            "fundamental_analysis": fa,
            "score": sc,
            "scenarios": cards,
            "signal": sig,
            "synthetic": market[t]["synthetic"],
            "candles": _serialize(df, "%Y-%m-%d"),
        }
        report("indicadores", i, len(tickers))

    scan = []
    for i, item in enumerate(universe, 1):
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
            "synthetic": market[t]["synthetic"],
        })
        report("scanner", i, len(universe))
    scan.sort(key=lambda a: -a["score"])

    ai = {
        "mode": "regras",
        "disclaimer": signals.DISCLAIMER,
        "portfolio": signals.portfolio_review(
            wallet, {t: signals_by_ticker[t] for t in held if t in signals_by_ticker}, profile
        ),
        "projection": wallet.get("projection", {}),
        "opportunities": signals.scanner_suggestions(scan, wallet["positions"], profile),
    }
    if narrative.enabled(source, use_llm):
        summary = narrative.portfolio_summary(
            _narrative_facts(
                wallet,
                ai["portfolio"],
                {t: signals_by_ticker[t] for t in held if t in signals_by_ticker},
                profile,
            )
        )
        if summary:
            ai["mode"] = "llm"
            ai["summary"] = summary

    return schema.check({
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "source": source,
        "meta": {
            "ptax": meta["ptax"],
            "selic": meta["selic"],
            "fear_greed": meta["fear_greed"],
            "fear_greed_label": meta["fear_greed_label"],
            "universe": len(scan),
        },
        "horizons": list(analytics.HORIZONS),
        "logos": _logos(),
        "portfolio": wallet,
        "binance": account,
        "ai": ai,
        "assets": assets,
        "scan": scan,
    })


def _narrative_facts(wallet: dict, review: dict, signals: dict[str, dict], profile: str) -> dict:
    """Fatos com contexto para a narração: o que pesa, não o payload inteiro."""
    projection = (wallet.get("projection") or {}).get("90") or {}
    risk = wallet.get("risk") or {}
    return {
        "perfil": profile,
        "patrimonio_brl": wallet["totals"]["value_brl"],
        "resultado_desde_compra_brl": wallet["totals"]["pnl_brl"],
        "resultado_desde_compra_pct": wallet["totals"]["pnl_pct"],
        "variacao_dia_brl": wallet["totals"]["day_pnl_brl"],
        "posicoes": [
            {
                "ativo": p["ticker"],
                "nome": p["name"],
                "classe": p["class"],
                "peso_pct": p["weight"],
                "contribuicao_brl": p["pnl_brl"],
                "resultado_desde_compra_pct": p["pnl_pct"],
                "leitura": (signals.get(p["ticker"]) or {}).get("action"),
            }
            for p in wallet["positions"]
        ],
        "alocacao_pct": [
            {"classe": a["label"], "peso_pct": a["weight"]} for a in wallet.get("allocation", [])
        ],
        "exposicao": wallet.get("exposure"),
        "risco": {
            "volatilidade_anual_pct": risk.get("vol_annual"),
            "queda_maxima_pct": risk.get("max_drawdown"),
            "perda_em_dia_ruim_brl": risk.get("var95_1d_brl"),
        },
        "cenario_90d": {
            "ruim_brl": projection.get("p10_price"),
            "tipico_brl": projection.get("p50_price"),
            "bom_brl": projection.get("p90_price"),
            "chance_de_alta_pct": projection.get("prob_up"),
        },
        "veredito": review.get("verdict"),
        "a_favor": review.get("strengths"),
        "atencao": review.get("risks"),
        "ajustes": [
            {k: r[k] for k in ("ticker", "action", "from_weight", "to_weight")}
            for r in review.get("rebalance", [])
        ],
    }


def write(payload: dict) -> None:
    """Um arquivo de velas por ativo: a aba Ativos baixa só o papel que está na tela."""
    WEB.mkdir(parents=True, exist_ok=True)
    folder = WEB / "series"
    folder.mkdir(exist_ok=True)
    assets = {t: {k: v for k, v in a.items() if k != "candles"} for t, a in payload["assets"].items()}
    core = {**payload, "assets": assets}
    (WEB / "data.json").write_text(
        json.dumps(core, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    )
    keep = set()
    for ticker, asset in payload["assets"].items():
        path = folder / f"{ticker}.json"
        path.write_text(
            json.dumps({"candles": asset["candles"]}, separators=(",", ":"), ensure_ascii=False)
        )
        keep.add(path.name)
    # Ticker que saiu da carteira/universo não pode deixar arquivo para trás.
    for path in folder.glob("*.json"):
        if path.name not in keep:
            path.unlink()
    legacy = WEB / "series.json"
    if legacy.exists():
        legacy.unlink()


def intraday_series(ticker: str, source: str) -> list[list]:
    """Velas de 1 h sob demanda: o boot não busca mais intraday, só a aba Ativos pede."""
    classes = {
        item["ticker"]: item["class"] for item in [*portfolio.load_positions(), *load_universe()]
    }
    if classes.get(ticker) == "moeda":
        return []
    return _serialize(sources.intraday(ticker, source), "%Y-%m-%d %H:%M")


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


def _serialize(df: pd.DataFrame, stamp: str) -> list[list]:
    """Uma linha por candle; `to_numpy` evita o custo por célula do `iterrows`."""
    return [
        [d.strftime(stamp), o, h, lo, c, round(v, 0)]
        for d, (o, h, lo, c, v) in zip(df.index, df.to_numpy().tolist(), strict=True)
    ]
