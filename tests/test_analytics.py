from __future__ import annotations

import numpy as np
import pandas as pd

from stonks import analytics


def frame(days: int = 260) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    close = pd.Series(10 + np.cumsum(rng.normal(0.02, 0.2, days)))
    return pd.DataFrame({
        "open": close.shift(1).fillna(close.iloc[0]),
        "high": close * 1.01,
        "low": close * 0.99,
        "close": close,
        "volume": pd.Series(1_000.0, index=close.index),
    })


def test_metrics_nao_devolve_nan_com_serie_longa():
    metrics = analytics.metrics(frame())
    assert metrics["price"] > 0
    assert 0 <= metrics["rsi"] <= 100
    assert 0 <= metrics["vol30"] < 200
