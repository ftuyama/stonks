from __future__ import annotations

from stonks import signals

METRICS = {
    "price": 11.0,
    "sma20": 10.5,
    "sma50": 10.0,
    "sma200": 9.0,
    "rsi": 58.0,
    "macd_hist": 0.1,
    "sma50_slope": 1.5,
    "zscore200": 0.2,
    "dd_from_high": -5.0,
    "atr_pct": 2.0,
}
SCENARIOS = {"90": {"prob_up": 60.0, "p90_price": 12.0}}
FUNDAMENTALS = {"pl": 8.0, "pvp": 0.9, "dy": 6.0, "roe": 16.0}


def signal(*, total=60.0, position=None, profile="moderado", metrics=None):
    return signals.asset_signal(
        metrics={**METRICS, **(metrics or {})},
        score={"total": total},
        fundamentals=FUNDAMENTALS,
        analysis=None,
        scenarios=SCENARIOS,
        klass="acao",
        position=position,
        profile=profile,
    )


def test_sinal_e_deterministico_e_usa_vocabulario_conhecido():
    first = signal(position={"weight": 10.0, "pnl_pct": 3.0})
    second = signal(position={"weight": 10.0, "pnl_pct": 3.0})
    assert first == second
    assert first["action"] in {"comprar", "manter", "reduzir", "vender", "esperar"}
    assert 0 <= first["confidence"] <= 100
    assert first["triggers"]["stop"] < first["triggers"]["entrada"] <= 11.0


def test_peso_acima_do_teto_manda_reduzir_sem_zerar():
    sig = signal(total=70.0, position={"weight": 30.0, "pnl_pct": 10.0})
    assert sig["action"] == "reduzir"


def test_fora_da_carteira_compra_so_com_score_suficiente():
    assert signal(total=70.0)["action"] == "comprar"
    assert signal(total=45.0)["action"] == "esperar"


def test_perfil_muda_o_rigor_da_entrada():
    assert signal(total=55.0, profile="moderado")["action"] == "esperar"
    assert signal(total=55.0, profile="agressivo")["action"] == "comprar"


def test_sobrepeso_acima_do_teto_entra_no_rebalanceamento():
    wallet = {
        "totals": {"pnl_pct": 1.0},
        "risk": {"concentration": "Moderada", "vol_annual": 15.0, "hhi": 0.2},
        "exposure": {"crypto": 5.0},
        "positions": [
            {"ticker": "BBAS3", "class": "acao", "weight": 30.0},
            {"ticker": "USDT", "class": "cash", "weight": 10.0},
        ],
    }
    review = signals.portfolio_review(wallet, {"BBAS3": signal(total=70.0, position={"weight": 30.0, "pnl_pct": 10.0})})
    assert [r["ticker"] for r in review["rebalance"]] == ["BBAS3"]
    assert review["rebalance"][0]["to_weight"] == 20.0
