# AGENTS.md

Painel local de carteira B3 + cripto. Python gera `web/data.json`; front estático
(HTML/CSS/JS + ECharts vendorizado) só consome esse JSON. Sem build de front-end e sem
requisições externas no navegador.

## Comandos

```bash
uv sync
uv run stonks build          # gera web/data.json (mock)
uv run stonks build --live   # APIs públicas: Yahoo, Binance, BCB, F&G, fundamentus
uv run stonks serve --watch  # serve em :8787 e reconstrói ao editar data/*.csv
```

Não há suíte de testes nem linter configurado. Verifique mudanças rodando `build` e
conferindo a saída/servindo a página.

## Layout

- `src/stonks/sources.py` — mock determinístico + provedores HTTP (Yahoo, Binance, BCB, F&G, brapi)
- `src/stonks/analytics.py` — indicadores, regime, score, cenários
- `src/stonks/portfolio.py` — posições, P&L, alocação, risco
- `src/stonks/build.py` — monta o payload de `web/data.json`
- `src/stonks/cli.py` — `build` | `serve`
- `src/stonks/config.py` — paths e leitura manual do `.env`
- `src/stonks/cache.py` — cache dos JSONs em `data/cache/` (TTL 1 h)
- `web/` — `index.html`, `theme.css`, `app.js`; `app.js` é o grosso (≈680 linhas)
- `data/` — `portfolio.csv` e `universe.csv` são entrada editável; `cache/` e `web/data.json` são gerados (gitignored)

## Convenções

- Python 3.12+, `from __future__ import annotations`, type hints, stdlib + numpy/pandas/httpx.
- Textos de UI, comentários e mensagens em português.
- `build.py` concentra a montagem do JSON; cálculos pertencem a `analytics.py`/`portfolio.py`, chamadas HTTP a `sources.py`.
- Sempre preserve o modo `mock` funcionando: é o padrão e não pode depender de rede.
- Campos ausentes em vez de zeros falsos (score ignora componente sem dado).
- Cripto usa PTAX para converter para BRL; `class` ∈ `acao`, `etf`, `crypto`, `cash`.
- Não adicione dependências de front-end, bundler ou CDN: o ECharts já está vendorizado.
