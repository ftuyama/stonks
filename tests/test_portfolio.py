from __future__ import annotations

import pandas as pd
import pytest

from stonks import portfolio

ROW = {"ticker": "BBAS3", "class": "acao", "qty": 10, "avg_price": 20.0, "currency": "BRL", "name": "BB"}
RETURNS = {"BBAS3": pd.Series([0.01, -0.01, 0.02, 0.0])}


def market(**extra) -> dict:
    return {"BBAS3": {"price": 30.0, "price_brl": 30.0, "day_change": 1.0, "name": "BB", **extra}}


def test_normalize_rejeita_ticker_invalido():
    with pytest.raises(ValueError, match="ticker inválido"):
        portfolio.normalize([{**ROW, "ticker": "BBAS3;DROP"}])


def test_build_calcula_pnl_em_reais():
    wallet = portfolio.build([ROW], market(), 5.0, RETURNS)
    position = wallet["positions"][0]
    assert position["value_brl"] == 300.0
    assert position["cost_brl"] == 200.0
    assert position["pnl_brl"] == 100.0
    assert wallet["totals"]["pnl_pct"] == 50.0
    assert wallet["excluded"] == []


def test_build_exclui_posicao_com_cotacao_simulada():
    wallet = portfolio.build([ROW], market(synthetic=True), 5.0, RETURNS)
    assert wallet["positions"] == []
    assert wallet["excluded"][0]["ticker"] == "BBAS3"
    assert wallet["totals"]["value_brl"] == 0.0
