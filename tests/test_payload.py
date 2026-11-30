from __future__ import annotations

import json

import pytest

from stonks import build, schema


@pytest.fixture(scope="module")
def payload() -> dict:
    return build.build("mock")


def test_payload_segue_o_contrato_e_serializa_sem_nan(payload):
    assert set(schema.TOP_LEVEL) <= payload.keys()
    assert payload["assets"]
    json.dumps(payload, ensure_ascii=False, allow_nan=False)


def test_check_rejeita_payload_incompleto():
    with pytest.raises(ValueError, match="payload sem source"):
        schema.check({"generated_at": "agora"})
