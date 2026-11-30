"""Narração opcional por LLM sobre fatos já calculados.

Só roda com `--live`, `STONKS_LLM=on` e uma chave configurada. O modelo reescreve
os números do painel; nunca inventa dado. Qualquer falha devolve `None` e o
painel segue com o texto das regras.
"""
from __future__ import annotations

import hashlib
import json
import os

import httpx

from . import cache


def enabled(source: str) -> bool:
    return source == "live" and os.environ.get("STONKS_LLM", "").strip().lower() in {"1", "on", "true"}


def portfolio_summary(facts: dict) -> str | None:
    key = os.environ.get("LLM_API_KEY")
    if not key:
        return None
    base = os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    digest = hashlib.sha256(
        json.dumps(facts, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()[:16]
    cached = cache.read(f"llm_portfolio_{digest}", 3600)
    if cached:
        return cached.get("text")

    prompt = (
        "Reescreva os fatos de carteira abaixo em um parágrafo curto em português do Brasil, "
        "com tom direto e sem jargão. Use apenas os números fornecidos, não invente preços, "
        "não prometa retorno e não dê conselho de investimento. Fatos em JSON:\n"
        + json.dumps(facts, ensure_ascii=False)
    )
    try:
        resp = httpx.post(
            f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={
                "model": model,
                "temperature": 0.2,
                "max_tokens": 220,
                "messages": [{"role": "user", "content": prompt}],
            },
            timeout=20,
        )
        resp.raise_for_status()
        text = resp.json()["choices"][0]["message"]["content"].strip()
    except Exception:
        return None
    if not text:
        return None
    cache.write(f"llm_portfolio_{digest}", {"text": text})
    return text
