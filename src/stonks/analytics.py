"""Indicadores, regime, score e cenários. Tudo determinístico e auditável."""
from __future__ import annotations

import numpy as np
import pandas as pd

HORIZONS = (3, 7, 15, 30, 90)


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    up = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
    down = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False).mean()
    return 100 - 100 / (1 + up / down)


def atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    prev = df["close"].shift()
    tr = pd.concat(
        [df["high"] - df["low"], (df["high"] - prev).abs(), (df["low"] - prev).abs()], axis=1
    ).max(axis=1)
    return tr.ewm(alpha=1 / period, adjust=False).mean()


def metrics(df: pd.DataFrame) -> dict:
    close = df["close"]
    sma20, sma50, sma200 = (close.rolling(n).mean() for n in (20, 50, 200))
    macd = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    macd_hist = macd - macd.ewm(span=9, adjust=False).mean()
    rets = close.pct_change()
    last = float(close.iloc[-1])

    high52 = float(df["high"].tail(252).max())
    low52 = float(df["low"].tail(252).min())
    slope = float(sma50.iloc[-1] - sma50.iloc[-21]) / float(sma50.iloc[-21]) * 100

    trend = "Lateral"
    if last > float(sma200.iloc[-1]) and float(sma50.iloc[-1]) > float(sma200.iloc[-1]) and slope > 0:
        trend = "Alta"
    elif last < float(sma200.iloc[-1]) and float(sma50.iloc[-1]) < float(sma200.iloc[-1]) and slope < 0:
        trend = "Baixa"

    def ret(days: int) -> float:
        if len(close) <= days:
            return 0.0
        return float(close.iloc[-1] / close.iloc[-1 - days] - 1) * 100

    return {
        "price": _price(last),
        "day_change": round(float(rets.iloc[-1]) * 100, 2),
        "ret_7d": round(ret(5), 2),
        "ret_30d": round(ret(21), 2),
        "ret_90d": round(ret(63), 2),
        "ret_365d": round(ret(252), 2),
        "high52": _price(high52),
        "low52": _price(low52),
        "dd_from_high": round((last / high52 - 1) * 100, 2),
        "vol30": round(float(rets.tail(30).std()) * np.sqrt(252) * 100, 1),
        "vol90": round(float(rets.tail(90).std()) * np.sqrt(252) * 100, 1),
        "atr_pct": round(float(atr(df).iloc[-1]) / last * 100, 2),
        "rsi": round(float(rsi(close).iloc[-1]), 1),
        "macd_hist": round(float(macd_hist.iloc[-1]), 3),
        "sma20": _price(float(sma20.iloc[-1])),
        "sma50": _price(float(sma50.iloc[-1])),
        "sma200": _price(float(sma200.iloc[-1])),
        "sma50_slope": round(slope, 2),
        "trend": trend,
        "zscore200": round(float((last - sma200.iloc[-1]) / close.tail(200).std()), 2),
    }


def _price(value: float) -> float:
    """Câmbio e cripto baratas precisam de mais casas que R$ 0,01."""
    return round(value, 4 if abs(value) < 1 else 2)


def scenarios(close: pd.Series, horizons: tuple[int, ...] = HORIZONS) -> dict:
    """Distribuição empírica de retornos por horizonte — cenário, não previsão."""
    out = {}
    for h in horizons:
        sample = close.pct_change(h).dropna()
        if sample.empty:
            continue
        p10, p50, p90 = (float(v) for v in np.percentile(sample, [10, 50, 90]))
        out[str(h)] = {
            "p10": round(p10 * 100, 2),
            "p50": round(p50 * 100, 2),
            "p90": round(p90 * 100, 2),
            "prob_up": round(float((sample > 0).mean()) * 100, 1),
            "samples": int(sample.size),
        }
    return out


def score(m: dict, fund: dict | None) -> dict:
    """Score 0–100 com pesos explícitos. Componente indisponível é excluído, não zerado."""
    parts: list[dict] = []

    def add(name: str, points: float, max_points: float, why: str, available: bool = True):
        parts.append({"name": name, "points": round(points, 1), "max": max_points, "why": why, "available": available})

    def preco(v: float) -> str:
        return _br(v, 4 if abs(v) < 1 else 2)

    add("preço > SMA200", 14 if m["price"] > m["sma200"] else 0, 14,
        f"preço R$ {preco(m['price'])} vs SMA200 R$ {preco(m['sma200'])}")
    add("SMA50 > SMA200", 13 if m["sma50"] > m["sma200"] else 0, 13,
        f"SMA50 R$ {preco(m['sma50'])} vs SMA200 R$ {preco(m['sma200'])}")
    add("inclinação SMA50", 13 if m["sma50_slope"] > 0 else 0, 13, f"{m['sma50_slope']:+.2f}% em 20 pregoes")

    rsi_pts = 10 if 45 <= m["rsi"] <= 70 else (5 if m["rsi"] < 45 else 0)
    add("RSI saudável (45–70)", rsi_pts, 10, f"RSI {m['rsi']}")
    add("MACD positivo", 10 if m["macd_hist"] > 0 else 0, 10, f"histograma {m['macd_hist']:+.3f}")
    add("retorno 30d", 5 if m["ret_30d"] > 0 else 0, 5, f"{m['ret_30d']:+.2f}%")

    if fund:
        pl, dy = fund.get("pl"), fund.get("dy")
        val = 10 if pl and 0 < pl < 10 else (6 if pl and 0 < pl < 15 else 0)
        add("P/L atrativo", val, 10, f"P/L {pl}" if pl else "P/L indisponível", pl is not None)
        add("dividend yield", 10 if dy and dy > 6 else (6 if dy and dy > 4 else 0), 10,
            f"DY {dy}%" if dy else "DY indisponível", dy is not None)
        roe, payout = fund.get("roe"), fund.get("payout")
        add("ROE > 15%", 8 if roe and roe > 15 else 0, 8, f"ROE {roe}%" if roe else "—", roe is not None)
        add("payout sustentável", 4 if payout and payout < 80 else 0, 4, f"payout {payout}%" if payout else "—", payout is not None)
        npl = fund.get("npl")
        add("NPL < 4%", 3 if npl and npl < 4 else 0, 3, f"NPL {npl}%" if npl else "—", npl is not None)
    else:
        z = m["zscore200"]
        add("desconto vs SMA200", 10 if z < -1 else (7 if z < -0.3 else (3 if z < 0.7 else 0)), 10,
            f"z-score {z:+.2f}")
        add("proximidade do topo", 8 if m["dd_from_high"] > -10 else 2, 10,
            f"{m['dd_from_high']:+.1f}% da máxima de 52 semanas")

    available = [p for p in parts if p["available"]]
    total = sum(p["points"] for p in available) / max(sum(p["max"] for p in available), 1) * 100
    return {
        "total": round(total, 0),
        "label": _score_label(total),
        "parts": parts,
    }


def fundamental_analysis(fund: dict | None, selic: float | None = None) -> dict | None:
    """Leitura dos fundamentos em frases derivadas dos próprios números.

    Cada frase nasce de uma regra explícita; métrica ausente sai da leitura em vez
    de virar zero. A Selic é usada só como referência de retorno mínimo.
    """
    if not fund:
        return None
    pl, pvp, dy = fund.get("pl"), fund.get("pvp"), fund.get("dy")
    roe, payout, rev = fund.get("roe"), fund.get("payout"), fund.get("crescimento_receita")
    if all(v is None for v in (pl, pvp, dy, roe, payout, rev)):
        return None

    bullets: list[dict] = []

    def add(tone: str, text: str) -> None:
        bullets.append({"tone": tone, "text": text})

    if pl and pl > 0:
        ey = 100 / pl
        if selic:
            melhor = ey >= selic
            add(
                "pos" if melhor else "neg",
                f"O lucro rende {_br(ey)}% ao ano sobre o preço, "
                f"{'acima' if melhor else 'abaixo'} da Selic de {_br(selic)}%.",
            )
        else:
            add("neutral", f"O lucro rende {_br(ey)}% ao ano sobre o preço.")

    if roe is not None:
        if roe >= 15:
            add("pos", f"ROE de {_br(roe)}%: o patrimônio rende bem acima da renda fixa.")
        elif roe < 10:
            add(
                "neg",
                f"ROE de {_br(roe)}%: abaixo do custo de capital, o negócio destrói valor "
                "e o preço baixo é justificado.",
            )
        else:
            add("neutral", f"ROE de {_br(roe)}%: retorno mediano sobre o patrimônio.")

    if pvp is not None and pvp < 1:
        if roe is None:
            add("neutral", f"P/VP de {_br(pvp, 2)}: o mercado paga menos que o patrimônio.")
        else:
            add(
                "pos" if roe >= 12 else "neg",
                f"P/VP de {_br(pvp, 2)}: "
                + (
                    "o desconto sobre o patrimônio é sustentado pela qualidade do ROE."
                    if roe >= 12
                    else "com ROE baixo, o desconto é preço justo, não pechincha."
                ),
            )

    if rev is not None:
        if rev < -5:
            add(
                "neg",
                f"Receita caiu {_br(abs(rev))}% a/a: deterioração operacional e risco de "
                "armadilha de valor se o lucro de hoje não se repetir.",
            )
        elif rev > 10:
            add("pos", f"Receita cresceu {_br(rev)}% a/a: crescimento que sustenta o lucro.")
        else:
            add("neutral", f"Receita variou {_br(rev)}% a/a: praticamente estável.")

    if dy is not None and payout is not None:
        if payout > 80:
            add(
                "neg",
                f"Payout de {_br(payout, 0)}%: quase todo o lucro é distribuído, "
                "o dividendo pode não se repetir.",
            )
        elif selic and dy >= selic:
            add(
                "pos",
                f"DY de {_br(dy)}% com payout de {_br(payout, 0)}%: renda acima da Selic "
                "sem comprometer o lucro.",
            )
        else:
            add(
                "neutral",
                f"DY de {_br(dy)}% com payout de {_br(payout, 0)}%: dividendo sustentável, "
                "mas abaixo da renda fixa.",
            )

    if roe is not None and payout is not None:
        g = roe * (1 - payout / 100)
        add(
            "pos" if g >= 8 else "neutral",
            f"Crescimento sustentável de ~{_br(g)}% ao ano (ROE × lucro retido).",
        )

    cheap = (pl is not None and 0 < pl < 10) or (pvp is not None and 0 < pvp < 1)
    fraca = roe is not None and roe < 10
    encolhendo = rev is not None and rev < -5
    forte = roe is not None and roe >= 15 and not encolhendo

    if forte:
        headline, tone = "Qualidade sustenta o preço", "pos"
    elif cheap and (fraca or encolhendo):
        headline, tone = "Barato no múltiplo, fraco no fundamento", "neg"
    elif fraca or encolhendo:
        headline, tone = "Fundamentos sob pressão", "neg"
    elif cheap:
        headline, tone = "Preço baixo para os fundamentos atuais", "pos"
    else:
        headline, tone = "Sem sinais fortes nos fundamentos", "neutral"

    return {"headline": headline, "tone": tone, "bullets": bullets}


def _br(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def _score_label(total: float) -> str:
    if total >= 70:
        return "Forte"
    if total >= 55:
        return "Construtivo"
    if total >= 40:
        return "Neutro"
    return "Fraco"


def horizon_cards(scen: dict, price: float) -> dict:
    """Níveis absolutos para desenhar o leque no gráfico."""
    return {
        h: {
            **data,
            "p10_price": _price(price * (1 + data["p10"] / 100)),
            "p50_price": _price(price * (1 + data["p50"] / 100)),
            "p90_price": _price(price * (1 + data["p90"] / 100)),
        }
        for h, data in scen.items()
    }
