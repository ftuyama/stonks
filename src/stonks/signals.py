"""Sugestões a partir dos números do painel.

Cada ação nasce de regras explícitas sobre tendência, momento, valor, fundamentos
e cenário. Não há previsão de preço: a leitura é do que já está calculado.
O perfil de risco só ajusta os limites; não define alocação de caixa.
"""
from __future__ import annotations

import math

from .portfolio import DEFAULT_PROFILE, normalize_profile

DISCLAIMER = (
    "Leituras geradas por regras explícitas a partir dos dados do painel. "
    "Não constituem recomendação de investimento."
)

# Teto por ativo, rigor para comprar e limite de lucro para realizar.
_PROFILE = {
    "conservador": {"weight_cap": 12.0, "buy_min": 62, "hold_min": 42, "trim_pnl": 60.0, "crypto_cap": 10.0, "vol_max": 22.0},
    "moderado": {"weight_cap": 20.0, "buy_min": 58, "hold_min": 38, "trim_pnl": 100.0, "crypto_cap": 20.0, "vol_max": 32.0},
    "agressivo": {"weight_cap": 30.0, "buy_min": 52, "hold_min": 32, "trim_pnl": 150.0, "crypto_cap": 35.0, "vol_max": 45.0},
}

# Alvo por classe entre os ativos de risco (caixa fica fora da conta).
_CLASS_TARGET = {
    "conservador": {"acao": 55.0, "etf": 35.0, "crypto": 10.0},
    "moderado": {"acao": 55.0, "etf": 25.0, "crypto": 20.0},
    "agressivo": {"acao": 50.0, "etf": 20.0, "crypto": 30.0},
}

_CLASS_NAME = {"acao": "Ações", "etf": "ETFs", "crypto": "Cripto"}


def asset_signal(
    *,
    metrics: dict,
    score: dict,
    fundamentals: dict | None,
    analysis: dict | None,
    scenarios: dict,
    klass: str,
    position: dict | None,
    profile: str = DEFAULT_PROFILE,
) -> dict:
    """Recomendação para um ativo, com motivos e níveis de preço."""
    cfg = _PROFILE[normalize_profile(profile)]
    price = _finite(metrics.get("price"))
    sma20 = _finite(metrics.get("sma20"))
    sma50 = _finite(metrics.get("sma50"))
    sma200 = _finite(metrics.get("sma200"))
    rsi = _finite(metrics.get("rsi"))
    macd = _finite(metrics.get("macd_hist"))
    slope = _finite(metrics.get("sma50_slope"))
    z = _finite(metrics.get("zscore200"))
    dd = _finite(metrics.get("dd_from_high"))
    atr_pct = _finite(metrics.get("atr_pct"))
    total = float(score.get("total") or 0)

    trend = 0
    if price is not None and sma200 is not None:
        trend += 1 if price > sma200 else -1
    if sma50 is not None and sma200 is not None:
        trend += 1 if sma50 > sma200 else -1
    if slope is not None:
        trend += 1 if slope > 0 else -1

    momentum = 0
    if rsi is not None:
        momentum += 1 if rsi >= 55 else (-1 if rsi <= 40 else 0)
    if macd is not None:
        momentum += 1 if macd > 0 else -1

    reasons: list[dict] = []

    def add(group: str, tone: str, text: str) -> None:
        reasons.append({"group": group, "tone": tone, "text": text})

    if price is not None and sma200 is not None:
        dist = (price / sma200 - 1) * 100
        add("tendência", "pos" if dist >= 0 else "neg",
            f"preço {_br(abs(dist))}% {'acima' if dist >= 0 else 'abaixo'} da SMA200")
    if sma50 is not None and sma200 is not None:
        cross = sma50 > sma200
        add("tendência", "pos" if cross else "neg",
            f"SMA50 {'acima' if cross else 'abaixo'} da SMA200")
    if slope is not None:
        add("tendência", "pos" if slope > 0 else "neg",
            f"inclinação da SMA50 em {_signed(slope)}% em 20 pregões")
    if rsi is not None:
        if rsi >= 70:
            add("momento", "neg", f"RSI {_br(rsi)} em sobrecompra")
        elif rsi <= 30:
            add("momento", "pos", f"RSI {_br(rsi)} em sobrevenda")
        else:
            add("momento", "neutral", f"RSI {_br(rsi)} em zona neutra")
    if macd is not None:
        add("momento", "pos" if macd > 0 else "neg",
            f"histograma MACD {_signed(macd, 3)}")
    if z is not None:
        add("valor", "pos" if z < -0.3 else ("neg" if z > 1.5 else "neutral"),
            f"z-score de {_signed(z, 2)} frente à SMA200")
    if dd is not None:
        add("valor", "pos" if dd > -10 else ("neg" if dd < -30 else "neutral"),
            f"{_signed(dd, 1)}% da máxima de 52 semanas")

    valuation = 0
    if z is not None:
        valuation += 1 if z < -0.3 else (-1 if z > 1.5 else 0)
    if fundamentals:
        pl, pvp, dy, roe = (fundamentals.get(k) for k in ("pl", "pvp", "dy", "roe"))
        if pl is not None and 0 < pl < 10:
            valuation += 1
            add("fundamentos", "pos", f"P/L de {_br(pl)}")
        elif pl is not None and pl >= 20:
            valuation -= 1
            add("fundamentos", "neg", f"P/L de {_br(pl)}")
        if pvp is not None and 0 < pvp < 1:
            valuation += 1
            add("fundamentos", "pos", f"P/VP de {_br(pvp, 2)}")
        if dy is not None and dy > 5:
            valuation += 1
            add("fundamentos", "pos", f"dividend yield de {_br(dy)}%")
        if roe is not None and roe >= 15:
            valuation += 1
            add("fundamentos", "pos", f"ROE de {_br(roe)}%")
        elif roe is not None and roe < 8:
            valuation -= 1
            add("fundamentos", "neg", f"ROE de {_br(roe)}%")
    elif analysis:
        for bullet in analysis.get("bullets", [])[:2]:
            add("fundamentos", bullet["tone"], bullet["text"])

    horizon = scenarios.get("90") or {}
    prob_up = _finite(horizon.get("prob_up"))
    if prob_up is not None:
        scenario_tilt = 1 if prob_up >= 55 else (-1 if prob_up <= 45 else 0)
        add("cenário", "pos" if scenario_tilt > 0 else ("neg" if scenario_tilt < 0 else "neutral"),
            f"{_br(prob_up)}% dos casos históricos subiram em 90 dias")
    else:
        scenario_tilt = 0

    tilt = trend + momentum + valuation + scenario_tilt
    weight = float(position.get("weight") or 0) if position else 0.0
    pnl_pct = float(position.get("pnl_pct") or 0) if position else 0.0

    if position:
        if total < 30 or (trend <= -2 and momentum < 0):
            action = "vender"
        elif weight > cfg["weight_cap"] or total < cfg["hold_min"] or (
            pnl_pct > cfg["trim_pnl"] and rsi is not None and rsi >= 68
        ):
            action = "reduzir"
        elif total >= cfg["buy_min"] and trend >= 1 and weight < cfg["weight_cap"] * 0.7:
            action = "comprar"
        else:
            action = "manter"
        if weight > cfg["weight_cap"]:
            add("posição", "neg",
                f"peso de {_br(weight)}% acima do teto de {_br(cfg['weight_cap'], 0)}% do perfil")
        elif weight and weight < cfg["weight_cap"] * 0.5 and action != "vender":
            add("posição", "pos",
                f"peso de {_br(weight)}% deixa espaço até o teto de {_br(cfg['weight_cap'], 0)}%")
        add("posição", "pos" if pnl_pct >= 0 else "neg",
            f"resultado de {_signed(pnl_pct)}% sobre o custo")
    else:
        action = "comprar" if total >= cfg["buy_min"] and trend >= 0 else "esperar"
        add("posição", "neutral", "ativo fora da carteira")

    tone = {"comprar": "pos", "manter": "neutral", "reduzir": "warn", "vender": "neg", "esperar": "neutral"}[action]
    headline = {
        "comprar": "Sinal a favor com espaço para aumentar a posição.",
        "manter": "Leitura construtiva, sem gatilho para mexer agora.",
        "reduzir": "Peso ou preço esticado: diminuir a exposição.",
        "vender": "Tendência e momento contra: sair da posição.",
        "esperar": "Fora da carteira, mas ainda sem confirmação para entrar.",
    }[action]

    confidence = round(max(20, min(95, 50 + tilt * 5 + (total - 50) * 0.5)))
    if action in {"reduzir", "vender"} and weight > cfg["weight_cap"]:
        # Estourar o teto do perfil é objetivo: a convicção não depende do momento.
        confidence = max(confidence, 70)

    return {
        "action": action,
        "tone": tone,
        "confidence": confidence,
        "headline": headline,
        "reasons": reasons,
        "triggers": _triggers(price, sma20, sma50, atr_pct, scenarios),
    }


def _triggers(price, sma20, sma50, atr_pct, scenarios) -> dict:
    if price is None:
        return {"entrada": None, "stop": None, "alvo": None}
    supports = [v for v in (sma50, price * (1 - 2 * atr_pct / 100) if atr_pct is not None else None) if v]
    stop = max(supports) if supports else price * 0.92
    stop = stop if stop < price else price * 0.95
    entry = min(price, sma20) if sma20 else price
    if entry <= stop:
        entry = price
    target = _finite((scenarios.get("90") or {}).get("p90_price"))
    if target is not None and target <= price:
        target = price * 1.1
    return {
        "entrada": _round(entry),
        "stop": _round(stop),
        "alvo": _round(target),
    }


def scanner_suggestions(
    scan: list[dict],
    positions: list[dict],
    profile: str = DEFAULT_PROFILE,
    limit: int = 6,
) -> list[dict]:
    """Ativos do scanner que preenchem lacunas da carteira."""
    cfg = normalize_profile(profile)
    targets = _CLASS_TARGET[cfg]
    invested = sum(p["value_brl"] for p in positions if p["class"] != "cash") or 1.0
    share: dict[str, float] = {}
    for p in positions:
        if p["class"] != "cash":
            share[p["class"]] = share.get(p["class"], 0.0) + p["value_brl"]
    share = {k: v / invested * 100 for k, v in share.items()}
    owned = {p["ticker"] for p in positions}

    out = []
    for item in scan:
        klass = item.get("class")
        if item["ticker"] in owned or klass not in targets:
            continue
        if item.get("score", 0) < 40:
            continue
        gap = targets[klass] - share.get(klass, 0.0)
        fit = item["score"] + max(-15.0, min(15.0, gap * 0.6))
        if item.get("trend") == "Baixa":
            fit -= 8
        if item.get("pl") and 0 < item["pl"] < 10:
            fit += 4
        if item.get("dy") and item["dy"] > 5:
            fit += 3

        reasons = []
        if gap > 5:
            reasons.append(f"{_CLASS_NAME[klass]} {_br(gap, 0)} p.p. abaixo do alvo do perfil")
        elif gap < -5:
            reasons.append(f"{_CLASS_NAME[klass]} {_br(abs(gap), 0)} p.p. acima do alvo do perfil")
        if item.get("trend") == "Alta":
            reasons.append("tendência de alta")
        if item.get("pl") and 0 < item["pl"] < 10:
            reasons.append(f"P/L de {_br(item['pl'])}")
        if item.get("dy") and item["dy"] > 5:
            reasons.append(f"DY de {_br(item['dy'])}%")

        out.append({
            "ticker": item["ticker"],
            "name": item["name"],
            "class": klass,
            "currency": item.get("currency"),
            "price": item.get("price"),
            "score": item.get("score"),
            "fit_score": round(max(0.0, min(100.0, fit))),
            "action": "comprar" if fit >= 60 else "esperar",
            "reasons": reasons,
        })

    out.sort(key=lambda a: (-a["fit_score"], a["ticker"]))
    return out[:limit]


def portfolio_review(wallet: dict, signals_by_ticker: dict[str, dict], profile: str = DEFAULT_PROFILE) -> dict:
    """Veredito da carteira, forças, riscos e rebalanceamento por teto."""
    cfg = _PROFILE[normalize_profile(profile)]
    totals = wallet.get("totals", {})
    risk = wallet.get("risk", {})
    positions = wallet.get("positions", [])
    strengths: list[str] = []
    risks: list[str] = []

    if risk.get("concentration") == "Alta":
        risks.append(f"concentração {risk['concentration'].lower()} (HHI {_br(risk.get('hhi', 0), 2)})")
    elif risk.get("concentration"):
        strengths.append(f"concentração {risk['concentration'].lower()}")

    vol = _finite(risk.get("vol_annual"))
    if vol is not None:
        if vol > cfg["vol_max"]:
            risks.append(f"volatilidade anual de {_br(vol)}% acima do limite de {_br(cfg['vol_max'], 0)}% do perfil")
        else:
            strengths.append(f"volatilidade anual de {_br(vol)}% dentro do perfil")

    crypto = _finite((wallet.get("exposure") or {}).get("crypto"))
    if crypto is not None:
        if crypto > cfg["crypto_cap"]:
            risks.append(f"cripto em {_br(crypto)}% acima do teto de {_br(cfg['crypto_cap'], 0)}% do perfil")
        else:
            strengths.append(f"exposição a cripto em {_br(crypto)}%")

    pnl_pct = _finite(totals.get("pnl_pct"))
    if pnl_pct is not None:
        (strengths if pnl_pct >= 0 else risks).append(f"resultado de {_signed(pnl_pct)}% sobre o custo")

    counts: dict[str, int] = {}
    for sig in signals_by_ticker.values():
        counts[sig["action"]] = counts.get(sig["action"], 0) + 1
    trimmed = counts.get("vender", 0) + counts.get("reduzir", 0)
    if trimmed:
        risks.append(f"{trimmed} posição(ões) pedem redução de exposição")
    if counts.get("comprar"):
        strengths.append(f"{counts['comprar']} posição(ões) com sinal de compra")

    if len(risks) >= 2:
        verdict, tone = "Carteira pede atenção", "neg"
    elif not risks and len(strengths) >= 2:
        verdict, tone = "Carteira bem posicionada", "pos"
    else:
        verdict, tone = "Carteira equilibrada", "neutral"

    rebalance = []
    for p in positions:
        sig = signals_by_ticker.get(p["ticker"], {})
        weight = float(p.get("weight") or 0)
        if p["class"] == "cash":
            continue
        if weight > cfg["weight_cap"]:
            rebalance.append({
                "ticker": p["ticker"],
                "action": "reduzir",
                "from_weight": round(weight, 1),
                "to_weight": round(cfg["weight_cap"], 1),
                "reason": f"peso acima do teto de {_br(cfg['weight_cap'], 0)}% do perfil",
            })
        elif sig.get("action") == "vender":
            rebalance.append({
                "ticker": p["ticker"],
                "action": "vender",
                "from_weight": round(weight, 1),
                "to_weight": 0.0,
                "reason": "tendência e momento contra",
            })
    rebalance.sort(key=lambda r: -r["from_weight"])

    return {"verdict": verdict, "tone": tone, "strengths": strengths, "risks": risks, "rebalance": rebalance}


def _finite(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _round(value: float | None) -> float | None:
    if value is None:
        return None
    return round(value, 4 if abs(value) < 1 else 2)


def _br(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def _signed(value: float, digits: int = 2) -> str:
    return f"{value:+.{digits}f}".replace(".", ",")
