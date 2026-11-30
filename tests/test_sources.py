from __future__ import annotations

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
