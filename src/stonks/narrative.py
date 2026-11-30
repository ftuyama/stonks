"""Narração opcional por LLM sobre fatos já calculados.

Só roda no modo live, quando ligada na aba Dados, e com uma chave configurada.
O modelo interpreta os números do painel; nunca inventa dado. Qualquer falha
devolve `None` e o painel segue com o texto das regras.
"""
from __future__ import annotations

import hashlib
import json
import os

import httpx

from . import cache

_PROMPT = """\
Você lê a carteira de um investidor pessoa física e escreve a leitura que aparece no painel.

Escreva para o dono da carteira, em português do Brasil, com visão de alto nível: o
raciocínio sobre o que os números significam juntos, não um resumo métrica a métrica.

Como escrever:
- Abra pelo que mais importa agora, não pelo patrimônio nem pela lista de indicadores.
- Conecte os dados: de onde vem o resultado (contribuicao_brl mostra quanto cada ativo
  soma ou tira), o que concentra o risco, o que sustenta o ganho e o que incomoda.
- Traduza o jargão: percentis viram cenário ruim, típico e bom; termos como HHI,
  z-score e VaR não aparecem.
- Cite no máximo três números, em algarismos, e só os que sustentam a conclusão.
  O resto vai em linguagem qualitativa ("peso alto", "risco sob controle").
- Feche dizendo o que merece atenção nas próximas semanas e qual posição ou classe
  pesa nisso.
- Escreva como um analista conversando: frases diretas, sem clichês de corretora
  como "trajetória de investimentos" ou "buscar equilíbrio".
- Dois parágrafos curtos, até 110 palavras no total, em texto corrido, sem títulos e
  sem listas.
- Descreva o efeito de cada ativo só com o que está nos fatos: não invente causa nem
  atribua perda a quem está no positivo.
- Use apenas os fatos fornecidos: não invente números, não projete além dos cenários,
  não prometa retorno e não dê recomendação de investimento.
"""


def available() -> bool:
    return bool(os.environ.get("LLM_API_KEY"))


def model() -> str:
    return os.environ.get("LLM_MODEL", "gpt-4o-mini")


def enabled(source: str, use_llm: bool) -> bool:
    return source == "live" and use_llm and available()


def portfolio_summary(facts: dict) -> str | None:
    key = os.environ.get("LLM_API_KEY")
    if not key:
        return None
    base = os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    prompt = _PROMPT + "\nFatos:\n" + json.dumps(facts, ensure_ascii=False)
    digest = hashlib.sha256(prompt.encode()).hexdigest()[:16]
    cached = cache.read(f"llm_portfolio_{digest}", 3600)
    if cached:
        return cached.get("text")

    try:
        resp = httpx.post(
            f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={
                "model": model,
                "temperature": 0.3,
                "max_tokens": 350,
                "messages": [{"role": "user", "content": prompt}],
            },
            timeout=30,
        )
        resp.raise_for_status()
        text = resp.json()["choices"][0]["message"]["content"].strip()
    except Exception:
        return None
    if not text:
        return None
    cache.write(f"llm_portfolio_{digest}", {"text": text})
    return text
