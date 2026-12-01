from __future__ import annotations

import pytest

from stonks import sources


def test_mock_e_deterministico_e_nao_e_sintetico():
    first = sources.candles("BBAS3", "mock", days=40, klass="acao")
    second = sources.candles("BBAS3", "mock", days=40, klass="acao")
    assert first.equals(second)
    assert len(first) > 0
    assert not first.attrs.get("synthetic")


def _sem_provedor(*_args, **_kwargs):
    raise RuntimeError("provedor fora do ar")


def test_live_cai_no_mock_com_marca_sintetica(monkeypatch):
    monkeypatch.setattr(sources, "_live_candles", _sem_provedor)
    monkeypatch.setattr(sources.cache, "read", lambda *_a, **_k: None)
    gravados = []
    monkeypatch.setattr(sources.cache, "write", lambda key, _payload: gravados.append(key))

    df = sources.candles("PETR4", "live", days=40, klass="acao")

    assert df.attrs["synthetic"] is True
    assert gravados == []


def test_live_intraday_cai_no_mock_com_marca_sintetica(monkeypatch):
    monkeypatch.setattr(sources, "_live_intraday", _sem_provedor)
    monkeypatch.setattr(sources.cache, "read", lambda *_a, **_k: None)
    gravados = []
    monkeypatch.setattr(sources.cache, "write", lambda key, _payload: gravados.append(key))

    df = sources.intraday("PETR4", "live")

    assert df.attrs["synthetic"] is True
    assert gravados == []


def test_custo_medio_binance_soma_pares_buscados_em_paralelo(monkeypatch):
    symbols = {
        "BTCUSDT": {"base": "BTC", "quote": "USDT"},
        "BTCBRL": {"base": "BTC", "quote": "BRL"},
    }
    trades = {
        "BTCUSDT": [{"time": 1, "qty": "1", "quoteQty": "100", "isBuyer": True,
                     "commission": "0", "commissionAsset": "USDT"}],
        "BTCBRL": [{"time": 2, "qty": "1", "quoteQty": "500", "isBuyer": True,
                    "commission": "0", "commissionAsset": "BRL"}],
    }
    monkeypatch.setattr(sources, "_binance_trades", lambda symbol, *_a: trades[symbol])

    # 1 BTC por 100 USDT + 1 BTC por 500 BRL (PTAX 5 → 100 USDT): custo médio 100.
    avg = sources._binance_avg_price("BTC", symbols, {"BTCUSDT": 100.0}, 5.0, "k", "s")

    assert avg == pytest.approx(100.0)
