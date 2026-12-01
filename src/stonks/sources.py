"""Fontes de market data.

`mock` (padrão) gera séries determinísticas, sem rede.
`live` usa as APIs públicas validadas: Yahoo (B3), Binance Vision (cripto),
BCB (PTAX), alternative.me (Fear & Greed) e fundamentus (fundamentos; brapi como
fallback opcional, exige `BRAPI_TOKEN`). A conta Binance (spot, somente leitura) usa a
API assinada e fica separada da carteira do CSV.
"""
from __future__ import annotations

import atexit
import hashlib
import hmac
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from urllib.parse import urlencode

import httpx
import numpy as np
import pandas as pd

from . import cache

YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart"
BINANCE = "https://data-api.binance.vision"
BINANCE_API = "https://api.binance.com"
BRAPI = "https://brapi.dev/api"
FUNDAMENTUS = "https://www.fundamentus.com.br/detalhes.php"
# O plano gratuito da brapi aceita 1 ativo por requisição; cache evita repetir a série.
FUNDAMENTALS_TTL = 6 * 3600
BALANCE_TTL = 300
PRICES_TTL = 300
TRADES_TTL = 3600
META_TTL = 900
STABLES = {"USDT", "USDC", "FDUSD", "BUSD", "TUSD", "DAI"}
# Cotações que conseguimos converter para USDT (preço atual ou PTAX).
CONVERT_QUOTES = {"USDT", "BRL", "FDUSD", "USDC", "TUSD", "BUSD", "DAI", "EUR", "BTC", "ETH", "BNB"}

# ticker -> (preço final simulado, drift anual, vol anual)
MOCK_PARAMS = {
    "BBAS3": (27.80, 0.10, 0.30),
    "ITUB4": (38.40, 0.12, 0.26),
    "BBDC4": (17.90, 0.08, 0.28),
    "SANB11": (29.50, 0.06, 0.30),
    "BPAC11": (43.20, 0.18, 0.34),
    "ITSA4": (11.80, 0.11, 0.27),
    "B3SA3": (11.50, 0.05, 0.31),
    "ABEV3": (12.40, 0.03, 0.25),
    "PETR3": (40.20, 0.09, 0.33),
    "PETR4": (38.50, 0.09, 0.33),
    "VALE3": (61.80, 0.07, 0.30),
    "PRIO3": (42.10, 0.16, 0.42),
    "WEGE3": (52.30, 0.14, 0.28),
    "TAEE11": (36.40, 0.08, 0.22),
    "RADL3": (21.30, 0.05, 0.29),
    "MGLU3": (8.40, -0.04, 0.55),
    "LREN3": (16.90, 0.07, 0.36),
    "RENT3": (44.10, 0.06, 0.35),
    "SUZB3": (54.20, 0.05, 0.28),
    "GGBR4": (18.40, 0.04, 0.31),
    "CSNA3": (11.20, 0.01, 0.38),
    "ELET3": (41.80, 0.09, 0.29),
    "EQTL3": (34.60, 0.10, 0.26),
    "SBSP3": (78.40, 0.12, 0.24),
    "IVVB11": (355.00, 0.14, 0.20),
    "GOLD11": (12.90, 0.04, 0.18),
    "BOVA11": (135.40, 0.09, 0.18),
    "SMAL11": (104.80, 0.07, 0.26),
    "XINA11": (12.10, 0.03, 0.30),
    "HASH11": (58.90, 0.15, 0.55),
    "NASD11": (17.80, 0.16, 0.22),
    "SPXI11": (322.40, 0.14, 0.20),
    "B5P211": (92.30, 0.08, 0.06),
    "BTCUSDT": (59800.00, 0.20, 0.52),
    "ETHUSDT": (3120.00, 0.22, 0.60),
    "SOLUSDT": (142.00, 0.25, 0.78),
    "BNBUSDT": (540.00, 0.18, 0.55),
    "XRPUSDT": (1.42, 0.10, 0.70),
    "ADAUSDT": (0.48, 0.05, 0.75),
    "DOGEUSDT": (0.11, 0.03, 0.85),
    "AVAXUSDT": (19.80, 0.08, 0.80),
    "LINKUSDT": (13.60, 0.12, 0.68),
    "DOTUSDT": (3.90, 0.02, 0.70),
    "LTCUSDT": (78.40, 0.06, 0.60),
    "TRXUSDT": (0.28, 0.14, 0.58),
    "USDBRL": (5.55, 0.02, 0.10),
    "EURBRL": (6.06, 0.02, 0.09),
    "GBPBRL": (7.26, 0.02, 0.09),
    "JPYBRL": (0.0347, 0.02, 0.11),
    "CHFBRL": (6.62, 0.02, 0.09),
    "CADBRL": (3.89, 0.02, 0.10),
    "AUDBRL": (3.67, 0.02, 0.11),
}

FUNDAMENTALS_MOCK = {
    "BBAS3": {"pl": 5.8, "pvp": 0.8, "dy": 9.2, "roe": 14.1, "payout": 45.0, "npl": 3.1, "basileia": 15.6, "crescimento_receita": 6.4},
    "ITUB4": {"pl": 9.4, "pvp": 1.9, "dy": 6.1, "roe": 21.3, "payout": 55.0, "npl": 2.6, "basileia": 14.2, "crescimento_receita": 8.9},
    "BBDC4": {"pl": 7.2, "pvp": 1.0, "dy": 7.4, "roe": 14.8, "payout": 50.0, "npl": 3.4, "basileia": 15.1, "crescimento_receita": 5.2},
    "SANB11": {"pl": 8.1, "pvp": 1.2, "dy": 6.8, "roe": 15.2, "payout": 52.0, "npl": 3.0, "basileia": 14.8, "crescimento_receita": 7.1},
    "BPAC11": {"pl": 12.6, "pvp": 2.4, "dy": 3.2, "roe": 22.7, "payout": 40.0, "npl": 1.1, "basileia": 18.4, "crescimento_receita": 18.5},
    "PETR4": {"pl": 4.9, "pvp": 1.1, "dy": 14.2, "roe": 24.6, "payout": 60.0, "npl": None, "basileia": None, "crescimento_receita": -3.1},
    "VALE3": {"pl": 6.1, "pvp": 1.3, "dy": 9.8, "roe": 19.4, "payout": 55.0, "npl": None, "basileia": None, "crescimento_receita": 2.7},
    "WEGE3": {"pl": 38.2, "pvp": 11.4, "dy": 1.1, "roe": 31.2, "payout": 40.0, "npl": None, "basileia": None, "crescimento_receita": 14.8},
    "TAEE11": {"pl": 8.4, "pvp": 1.6, "dy": 7.9, "roe": 19.8, "payout": 85.0, "npl": None, "basileia": None, "crescimento_receita": 4.1},
}

MOCK_META = {"ptax": 5.543, "selic": 15.0, "fear_greed": 12, "fear_greed_label": "Extreme Fear"}


def is_crypto(ticker: str) -> bool:
    return ticker.endswith("USDT")


def _seed(ticker: str) -> int:
    return int(hashlib.sha256(ticker.encode()).hexdigest()[:8], 16)


def _mock_params(ticker: str) -> tuple[float, float, float]:
    if ticker in MOCK_PARAMS:
        return MOCK_PARAMS[ticker]
    spec = np.random.default_rng(_seed(ticker) + 1)
    scale = (0.5, 6000.0) if is_crypto(ticker) else (4.0, 120.0)
    base = round(float(np.exp(spec.uniform(np.log(scale[0]), np.log(scale[1])))), 2)
    drift, vol = float(spec.uniform(-0.06, 0.30)), float(spec.uniform(0.20, 0.55))
    return base, drift, vol


def _mock_candles(ticker: str, days: int, klass: str | None = None) -> pd.DataFrame:
    base, drift, vol = _mock_params(ticker)
    rng = np.random.default_rng(_seed(ticker))
    n = days
    end = pd.Timestamp.today().normalize()
    idx = pd.date_range(end=end, periods=n, freq="D" if is_crypto(ticker) else "B")

    t = np.arange(n)
    cycle = 0.10 * np.sin(2 * np.pi * t / 210 + rng.uniform(0, 6)) / 252
    logret = drift / 252 + cycle + rng.normal(0, vol / np.sqrt(252), n)
    close = 100 * np.exp(np.cumsum(logret))
    close *= base / close[-1]

    gap = rng.normal(0, 0.004, n)
    open_ = np.empty(n)
    open_[0] = close[0] * (1 - gap[0])
    open_[1:] = close[:-1] * (1 + gap[1:])
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.010, n)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.010, n)))
    volume = rng.lognormal(14, 0.4, n)

    df = pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=idx,
    )
    # Câmbio precisa de mais casas: JPY/BRL vale ~0,035 e 2 casas achatam a série.
    return df.round(6) if klass == "moeda" else df.round(2)


def _intraday_index(ticker: str, days: int) -> pd.DatetimeIndex:
    """Sessões por hora: cripto 24 h; ações/ETFs no pregão da B3 (10h–17h)."""
    end = pd.Timestamp.now().floor("h")
    if is_crypto(ticker):
        return pd.date_range(end=end, periods=days * 24, freq="h")
    sessions = pd.bdate_range(end=end.normalize(), periods=days)
    stamps = [s + pd.Timedelta(hours=h) for s in sessions for h in range(10, 18)]
    return pd.DatetimeIndex([t for t in stamps if t <= end])


def _mock_intraday(ticker: str, days: int) -> pd.DataFrame:
    base, drift, vol = _mock_params(ticker)
    rng = np.random.default_rng(_seed(ticker) + 7)
    idx = _intraday_index(ticker, days)
    n = len(idx)
    steps = 24 * 365 if is_crypto(ticker) else 8 * 252
    t = np.arange(n)
    cycle = 0.10 * np.sin(2 * np.pi * t / steps + rng.uniform(0, 6)) / steps
    logret = drift / steps + cycle + rng.normal(0, vol / np.sqrt(steps), n)
    close = 100 * np.exp(np.cumsum(logret))
    close *= base / close[-1]

    gap = rng.normal(0, 0.001, n)
    open_ = np.empty(n)
    open_[0] = close[0] * (1 - gap[0])
    open_[1:] = close[:-1] * (1 + gap[1:])
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.002, n)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.002, n)))
    volume = rng.lognormal(12, 0.4, n)

    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=idx,
    ).round(2)


def _live_candles(ticker: str, klass: str | None = None) -> pd.DataFrame:
    if is_crypto(ticker):
        resp = _get(f"{BINANCE}/api/v3/klines", {"symbol": ticker, "interval": "1d", "limit": 1000})
        rows = resp.json()
        idx = pd.to_datetime([r[0] for r in rows], unit="ms").normalize()
        df = pd.DataFrame(rows, index=idx, columns=[
            "open_time", "open", "high", "low", "close", "volume",
            "close_time", "qav", "trades", "tbb", "tbq", "ignore",
        ])
        df = df[["open", "high", "low", "close", "volume"]].astype(float)
        return df.round(2)

    symbol = f"{ticker}=X" if klass == "moeda" else f"{ticker}.SA"
    resp = _get(f"{YAHOO}/{symbol}", {"range": "3y", "interval": "1d", "events": "div,splits"})
    result = resp.json()["chart"]["result"][0]
    quote = result["indicators"]["quote"][0]
    idx = pd.to_datetime(result["timestamp"], unit="s").normalize()
    df = pd.DataFrame(
        {k: quote[k] for k in ("open", "high", "low", "close", "volume")}, index=idx
    ).dropna()
    df = df.astype(float)
    return df.round(6) if klass == "moeda" else df.round(2)


def candles(ticker: str, source: str, days: int = 760, klass: str | None = None) -> pd.DataFrame:
    if source == "mock":
        return _mock_candles(ticker, days, klass)
    cached = cache.read(f"candles_{source}_{ticker}", ttl=3600)
    if cached:
        df = pd.DataFrame(cached["rows"], index=pd.to_datetime(cached["index"]))
        return df
    try:
        df = _live_candles(ticker, klass)
    except Exception:
        # Não cacheia o fallback simulado: ele seria servido como real pela próxima hora.
        # A marca `synthetic` impede que o build use esse preço como cotação real.
        df = _mock_candles(ticker, days, klass)
        df.attrs["synthetic"] = True
        return df
    cache.write(f"candles_{source}_{ticker}", {"index": [d.isoformat() for d in df.index], "rows": df.to_dict("records")})
    return df


def _live_intraday(ticker: str) -> pd.DataFrame:
    if is_crypto(ticker):
        # 720 velas de 1 h cobrem os últimos 30 dias.
        resp = _get(f"{BINANCE}/api/v3/klines", {"symbol": ticker, "interval": "1h", "limit": 720})
        rows = resp.json()
        # A Binance devolve epoch em UTC; o gráfico usa hora de Brasília, como o Yahoo.
        idx = (
            pd.to_datetime([r[0] for r in rows], unit="ms", utc=True)
            .tz_convert("America/Sao_Paulo")
            .tz_localize(None)
        )
        df = pd.DataFrame(rows, index=idx, columns=[
            "open_time", "open", "high", "low", "close", "volume",
            "close_time", "qav", "trades", "tbb", "tbq", "ignore",
        ])
        df = df[["open", "high", "low", "close", "volume"]].astype(float)
        return df.round(2)

    symbol = f"{ticker}.SA"
    resp = _get(f"{YAHOO}/{symbol}", {"range": "1mo", "interval": "60m", "events": "div,splits"})
    result = resp.json()["chart"]["result"][0]
    quote = result["indicators"]["quote"][0]
    # Yahoo devolve UTC; converte para o horário de Brasília antes de exibir.
    idx = (
        pd.to_datetime(result["timestamp"], unit="s", utc=True)
        .tz_convert("America/Sao_Paulo")
        .tz_localize(None)
    )
    df = pd.DataFrame(
        {k: quote[k] for k in ("open", "high", "low", "close", "volume")}, index=idx
    ).dropna()
    return df.astype(float).round(2)


def intraday(ticker: str, source: str, days: int = 30) -> pd.DataFrame:
    if source == "mock":
        return _mock_intraday(ticker, days)
    cached = cache.read(f"intraday_{source}_{ticker}", ttl=3600)
    if cached:
        df = pd.DataFrame(cached["rows"], index=pd.to_datetime(cached["index"]))
        return df
    try:
        df = _live_intraday(ticker)
    except Exception:
        df = _mock_intraday(ticker, days)
        df.attrs["synthetic"] = True
        return df
    cache.write(f"intraday_{source}_{ticker}", {"index": [d.isoformat() for d in df.index], "rows": df.to_dict("records")})
    return df


def fundamentals(
    tickers: list[str],
    source: str,
    etf_tickers: set[str] | None = None,
    on_done=None,
) -> dict[str, dict | None]:
    etfs = etf_tickers or set()
    if source == "mock":
        return {
            t: FUNDAMENTALS_MOCK.get(t)
            or (_synthetic_fund(t) if not is_crypto(t) and t not in etfs else None)
            for t in tickers
        }

    token = os.environ.get("BRAPI_TOKEN")
    out: dict[str, dict | None] = {}
    equities = [t for t in tickers if not is_crypto(t) and t not in etfs]

    def fetch(t: str) -> dict | None:
        fund = cache.read(f"fundamentals_{t}", FUNDAMENTALS_TTL)
        if not fund:
            fund = _clean(_fundamentus(t) or _brapi(t, token))
            if fund:
                cache.write(f"fundamentals_{t}", fund)
        return fund

    # Cada ativo é uma requisição HTTP: em série, 47 ações custam mais de um minuto.
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(fetch, t): t for t in equities}
        for done, future in enumerate(as_completed(futures), 1):
            fund = future.result()
            if fund:
                out[futures[future]] = fund
            if on_done:
                on_done(done, len(equities))
    return {t: out.get(t) for t in tickers}


def _fundamentus(ticker: str) -> dict | None:
    try:
        html = _get(FUNDAMENTUS, {"papel": ticker}).text
    except Exception:
        return None
    if f'<span class="txt">{ticker}</span>' not in html:
        return None
    cells = dict(
        re.findall(
            r'<span class="txt">([^<]+)</span></td>\s*<td class="data[^"]*">\s*<span class="txt">([^<]*)</span>',
            html,
        )
    )
    pl, dy = _number(cells.get("P/L")), _number(cells.get("Div. Yield"))
    return {
        "pl": pl,
        "pvp": _number(cells.get("P/VP")),
        "dy": dy,
        "roe": _number(cells.get("ROE")),
        # payout = dividendos / lucro = DY × P/L
        "payout": round(pl * dy, 1) if pl and dy and pl > 0 else None,
        "npl": None,
        "basileia": None,
        "crescimento_receita": _number(cells.get("Cres. Rec (5a)")),
    }


def _brapi(ticker: str, token: str | None) -> dict | None:
    if not token:
        return None
    try:
        resp = _get(f"{BRAPI}/quote/{ticker}", {"token": token, "fundamental": "true"})
        results = resp.json().get("results") or []
    except Exception:
        return None
    return _normalize_brapi(results[0]) if results else None


def _clean(fund: dict | None) -> dict | None:
    if not fund or all(v is None for v in fund.values()):
        return None
    return fund


def _number(text: str | None) -> float | None:
    if not text:
        return None
    try:
        return float(text.replace("%", "").replace(".", "").replace(",", ".").strip())
    except ValueError:
        return None


def binance_account(ptax: float) -> dict:
    """Saldos spot da conta Binance, separados da carteira do CSV."""
    key = os.environ.get("BINANCE_API_KEY")
    secret = os.environ.get("BINANCE_API_SECRET")
    if not key or not secret:
        return _binance_error(
            "Defina BINANCE_API_KEY e BINANCE_API_SECRET no .env para ver a conta.",
            configured=False,
        )

    raw = cache.read("binance_account", BALANCE_TTL)
    if raw is None:
        try:
            raw = _signed_get("/api/v3/account", key, secret)
            cache.write("binance_account", raw)
        except Exception as exc:
            return _binance_failure(exc, "ler a conta")

    try:
        prices = _binance_prices()
    except Exception as exc:
        return _binance_failure(exc, "cotar os ativos")

    rows, unpriced = [], []
    for balance in raw.get("balances", []):
        asset = balance["asset"]
        qty = float(balance["free"]) + float(balance["locked"])
        if qty <= 0:
            continue
        # Simple Earn: o saldo fica em LD<ATIVO> (ex.: LDBTC), 1:1 com o ativo-base.
        earn = asset.startswith("LD") and (
            f"{asset[2:]}USDT" in prices or asset[2:] in STABLES
        )
        base = asset[2:] if earn else asset
        price = 1.0 / ptax if base == "BRL" else _binance_price(base, prices)
        if price is None:
            unpriced.append(asset)
            continue
        rows.append({
            "asset": base,
            "earn": earn,
            "qty": qty,
            "price_usdt": price,
            "value_usdt": qty * price,
        })

    try:
        symbols = _binance_symbols()
    except Exception:
        symbols = {}
    for r in rows:
        base = r["asset"]
        r["avg_price_usdt"] = r["price_usdt"] if base in STABLES or base == "BRL" else (
            _binance_avg_price(base, symbols, prices, ptax, key, secret) if symbols else None
        )
        r["spark"], r["day_change"], r["ret_60d"] = [], 0.0, None
        if base not in STABLES and base != "BRL":
            try:
                close = candles(f"{base}USDT", "live")["close"]
                r["spark"] = [round(float(v), 2) for v in close.tail(60)]
                if len(close) >= 2:
                    r["day_change"] = round(float(close.iloc[-1] / close.iloc[-2] - 1) * 100, 2)
                if len(close) >= 61:
                    r["ret_60d"] = round(float(close.iloc[-1] / close.iloc[-61] - 1) * 100, 2)
            except Exception:
                pass

    total = sum(r["value_usdt"] for r in rows)
    day_pnl = 0.0
    for r in rows:
        r["value_usdt"] = round(r["value_usdt"], 2)
        r["weight"] = round(r["value_usdt"] / total * 100, 1) if total else 0.0
        r["cost_usdt"] = round(r["qty"] * r["avg_price_usdt"], 2) if r["avg_price_usdt"] else None
        r["pnl_usdt"] = round(r["value_usdt"] - r["cost_usdt"], 2) if r["cost_usdt"] else None
        r["pnl_pct"] = (
            round((r["value_usdt"] / r["cost_usdt"] - 1) * 100, 2) if r["cost_usdt"] else None
        )
        if r["day_change"] and r["day_change"] != -100:
            day_pnl += r["value_usdt"] - r["value_usdt"] / (1 + r["day_change"] / 100)
    rows.sort(key=lambda r: -r["value_usdt"])
    cost = sum(r["cost_usdt"] or 0 for r in rows)
    pnl = sum(r["pnl_usdt"] or 0 for r in rows)

    return {
        "ok": True,
        "configured": True,
        "reason": None,
        "fetched_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "total_usdt": round(total, 2),
        "cost_usdt": round(cost, 2),
        "pnl_usdt": round(pnl, 2),
        "pnl_pct": round(pnl / cost * 100, 2) if cost else None,
        "day_pnl_usdt": round(day_pnl, 2),
        "assets": rows,
        "unpriced": unpriced,
    }


def _binance_price(asset: str, prices: dict[str, float]) -> float | None:
    if asset in STABLES:
        return prices.get(f"{asset}USDT", 1.0)
    return prices.get(f"{asset}USDT")


def binance_offline() -> dict:
    """Fora do modo live não há conta: o painel mostra o aviso em vez de esperar."""
    return _binance_error(
        "A conta Binance é lida apenas no modo ao vivo (--live).", configured=False
    )


def binance_pending() -> dict:
    """Placeholder enquanto a leitura assinada roda em segundo plano no `serve`."""
    return {"ok": False, "configured": None, "pending": True, "reason": None, "assets": []}


def _binance_error(
    reason: str,
    configured: bool,
    code: int | None = None,
    detail: str | None = None,
) -> dict:
    return {
        "ok": False,
        "configured": configured,
        "reason": reason,
        "code": code,
        "detail": detail,
        "assets": [],
    }


def _binance_failure(exc: Exception, action: str) -> dict:
    """Traduz a falha HTTP em uma mensagem curta para a tela; guarda o texto bruto à parte."""
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status == 451:
        reason = (
            "A Binance bloqueia o acesso desta região. A API spot não responde aqui, "
            "então a conta não pode ser lida; a carteira do CSV não é afetada."
        )
    elif status in (401, 403):
        reason = (
            "A Binance recusou a chave. Confira BINANCE_API_KEY e BINANCE_API_SECRET "
            "no .env e se a chave tem permissão de leitura."
        )
    elif status in (418, 429):
        reason = "A Binance limitou as requisições. Tente de novo em alguns minutos."
    elif status is not None and status >= 500:
        reason = "A Binance está instável. Tente de novo em instantes."
    elif status is not None:
        reason = f"A Binance não aceitou o pedido para {action}."
    else:
        reason = f"Não foi possível conectar à Binance ao {action}. Verifique a rede e tente de novo."
    return _binance_error(reason, configured=True, code=status, detail=f"{type(exc).__name__}: {exc}")


def _signed_get(path: str, key: str, secret: str, extra: dict | None = None) -> dict | list:
    params = {"timestamp": int(time.time() * 1000), "recvWindow": 5000, **(extra or {})}
    query = urlencode(params)
    signature = hmac.new(secret.encode(), query.encode(), hashlib.sha256).hexdigest()
    resp = _http().get(
        f"{BINANCE_API}{path}",
        params={**params, "signature": signature},
        headers={"X-MBX-APIKEY": key},
    )
    resp.raise_for_status()
    return resp.json()


def _binance_prices() -> dict[str, float]:
    cached = cache.read("binance_prices", PRICES_TTL)
    if cached:
        return cached
    resp = _get(f"{BINANCE_API}/api/v3/ticker/price", {})
    prices = {item["symbol"]: float(item["price"]) for item in resp.json()}
    if prices:
        cache.write("binance_prices", prices)
    return prices


def _binance_symbols() -> dict[str, dict]:
    cached = cache.read("binance_symbols", 86400)
    if cached:
        return cached
    resp = _get(f"{BINANCE}/api/v3/exchangeInfo", {})
    symbols = {
        s["symbol"]: {"base": s["baseAsset"], "quote": s["quoteAsset"]}
        for s in resp.json()["symbols"]
    }
    if symbols:
        cache.write("binance_symbols", symbols)
    return symbols


def _binance_trades(symbol: str, key: str, secret: str) -> list[dict]:
    cached = cache.read(f"binance_trades_{symbol}", TRADES_TTL)
    if cached is not None:
        return cached
    rows = _signed_get("/api/v3/myTrades", key, secret, {"symbol": symbol, "limit": 1000})
    cache.write(f"binance_trades_{symbol}", rows)
    return rows


def _usdt_rate(asset: str, prices: dict[str, float], ptax: float) -> float | None:
    if asset in STABLES:
        return 1.0
    if asset == "BRL":
        return 1.0 / ptax if ptax else None
    return prices.get(f"{asset}USDT")


def _binance_avg_price(
    asset: str,
    symbols: dict[str, dict],
    prices: dict[str, float],
    ptax: float,
    key: str,
    secret: str,
) -> float | None:
    """Custo médio estimado pelo histórico de trades, em USDT.

    Depósitos, P2P e transferências para a corretora não aparecem em myTrades:
    nesses casos o custo cobre só a parcela negociada. Também há o limite de
    1.000 trades por par.
    """
    pairs: list[tuple[str, dict, bool, float]] = []
    for symbol, info in symbols.items():
        holds_base, holds_quote = info["base"] == asset, info["quote"] == asset
        # Restringe os pares para não consultar centenas de mercados sem negociação.
        if holds_base:
            if info["quote"] not in CONVERT_QUOTES:
                continue
        elif holds_quote:
            if info["base"] not in CONVERT_QUOTES:
                continue
        else:
            continue
        quote_rate = _usdt_rate(info["quote"], prices, ptax)
        if quote_rate is None:
            continue
        pairs.append((symbol, info, holds_base, quote_rate))

    # Cada par é uma requisição assinada: em série, uma carteira grande passa de
    # dezenas de segundos. O pool é pequeno para não estourar o weight da API.
    def fetch(pair: tuple[str, dict, bool, float]) -> list[dict]:
        try:
            return _binance_trades(pair[0], key, secret)
        except Exception:
            return []

    events: list[tuple[int, float, float, bool]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        batches = list(pool.map(fetch, pairs))
    for (_, info, holds_base, quote_rate), trades in zip(pairs, batches):
        for t in trades:
            value = float(t["quoteQty"]) * quote_rate
            fee = float(t["commission"])
            fee_asset = t["commissionAsset"]
            if holds_base:
                qty = float(t["qty"])
                is_buy = bool(t["isBuyer"])
                if fee_asset == asset:
                    qty += -fee if is_buy else fee
                elif fee_asset == info["quote"]:
                    value += fee * quote_rate if is_buy else -fee * quote_rate
            else:
                qty = float(t["quoteQty"])
                is_buy = not bool(t["isBuyer"])
                if fee_asset == asset:
                    qty += -fee if is_buy else fee
            events.append((int(t["time"]), qty, value, is_buy))

    qty_held, cost = 0.0, 0.0
    for _, qty, value, is_buy in sorted(events):
        if qty <= 0:
            continue
        if is_buy:
            qty_held += qty
            cost += value
        elif qty_held > 0:
            sold = min(qty, qty_held)
            cost -= (cost / qty_held) * sold
            qty_held -= sold
            if qty_held <= 1e-12:
                qty_held, cost = 0.0, 0.0
    return cost / qty_held if qty_held > 0 and cost > 0 else None


def _synthetic_fund(ticker: str) -> dict:
    """Fundamentos simulados determinísticos para tickers sem valores explícitos."""
    rng = np.random.default_rng(_seed(ticker) + 7)
    return {
        "pl": round(float(rng.uniform(5, 18)), 1),
        "pvp": round(float(rng.uniform(0.7, 4.0)), 2),
        "dy": round(float(rng.uniform(1, 11)), 1),
        "roe": round(float(rng.uniform(8, 28)), 1),
        "payout": round(float(rng.uniform(25, 85)), 0),
        "npl": None,
        "basileia": None,
        "crescimento_receita": round(float(rng.uniform(-5, 20)), 1),
    }


def _normalize_brapi(item: dict) -> dict:
    stats = item.get("defaultKeyStatistics") or {}
    fin = item.get("financialData") or {}
    summ = item.get("summaryDetail") or {}

    def pick(*values):
        for v in values:
            if v not in (None, "", 0):
                return v
        return None

    return {
        "pl": pick(summ.get("trailingPE"), item.get("priceEarnings")),
        "pvp": pick(stats.get("priceToBook"), item.get("priceToBook")),
        "dy": pick(summ.get("dividendYield"), item.get("dividendYield")),
        "roe": pick(fin.get("returnOnEquity"), item.get("returnOnEquity")),
        "payout": pick(summ.get("payoutRatio"), item.get("payout")),
        "npl": None,
        "basileia": None,
        "crescimento_receita": pick(fin.get("revenueGrowth"), item.get("revenueGrowth")),
    }


def meta(source: str) -> dict:
    if source == "mock":
        return dict(MOCK_META)
    cached = cache.read("meta", META_TTL)
    if cached:
        return cached
    out = dict(MOCK_META)
    ok = True
    try:
        resp = _get("https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados/ultimos/1", {"formato": "json"})
        out["ptax"] = round(float(resp.json()[0]["valor"]), 4)
    except Exception:
        ok = False
    try:
        resp = _get("https://api.alternative.me/fng/", {"limit": 1})
        item = resp.json()["data"][0]
        out["fear_greed"] = int(item["value"])
        out["fear_greed_label"] = item["value_classification"]
    except Exception:
        ok = False
    # Falha não entra no cache: os valores de MOCK_META ficariam fixos pelo TTL.
    if ok:
        cache.write("meta", out)
    return out


def _get(url: str, params: dict):
    resp = _http().get(url, params=params)
    resp.raise_for_status()
    return resp


_CLIENT: httpx.Client | None = None
_CLIENT_LOCK = threading.Lock()


def _http() -> httpx.Client:
    """Cliente único: reaproveita a conexão entre as requisições.

    Cada `httpx.get` avulso paga DNS + handshake TLS (~0,5-1 s), o que domina o boot
    no modo live; com keep-alive a mesma série cai para ~100 ms.
    """
    global _CLIENT
    with _CLIENT_LOCK:
        if _CLIENT is None:
            _CLIENT = httpx.Client(
                headers={"User-Agent": "Mozilla/5.0 (compatible; stonks/0.1)"},
                timeout=15,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=16, max_keepalive_connections=16),
            )
            atexit.register(_CLIENT.close)
        return _CLIENT
