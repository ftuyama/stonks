# AGENTS.md

Painel local de carteira B3 + cripto. Python gera `web/data.json`; front estático
(HTML/CSS/JS + ECharts vendorizado) só consome esse JSON. A aba IR envia o extrato da B3
ao `serve` local e recebe o cálculo pronto. Sem build de front-end e sem requisições
externas no navegador.

## Comandos

```bash
uv sync
uv run stonks build          # gera web/data.json (mock)
uv run stonks build --live   # APIs públicas: Yahoo, Binance, BCB, F&G, fundamentus
uv run stonks serve --watch  # serve em :8787 e reconstrói ao editar data/*.csv
uv run pytest -q             # testes essenciais
uv run ruff check .          # lint mínimo
```

Antes de fechar uma mudança, rode `pytest` e `ruff`, além de `build` ou `serve` quando
ela mexer no payload ou na UI.

## Testes e lint

Suíte mínima e intencional: só o que protege contrato e dinheiro — contrato do payload
sem NaN, P&L em reais, exclusão de cotação simulada, mock determinístico e fallback
sintético. Não adicione teste para detalhe cosmético, não persiga cobertura e não crie
fixtures/fábricas sem necessidade.

O `ruff` roda apenas `E9` e `F` (erro de sintaxe, nome indefinido, import morto).
Formatação não é exigida e `ruff format` não deve ser aplicado ao repo. O CI
(`.github/workflows/ci.yml`) roda `ruff check .` e `pytest -q` em push na `main` e em
pull requests; não amplie a matriz nem adicione etapas sem pedido explícito.

## Layout

- `src/stonks/sources.py` — mock determinístico + provedores HTTP (Yahoo, Binance, BCB, F&G, brapi)
- `src/stonks/analytics.py` — indicadores, regime, score, cenários
- `src/stonks/portfolio.py` — posições, P&L, alocação, risco
- `src/stonks/build.py` — monta o payload de `web/data.json`
- `src/stonks/cli.py` — `build` | `serve`; APIs locais `GET/POST /api/portfolio` (aba Dados),
  `GET /api/binance` (conta Binance lida fora do build) e `POST /api/ir` (aba IR)
- `src/stonks/ir.py` — leitura de `.xlsx`/`.csv` da B3, preço médio, isenção e DARF
- `src/stonks/schema.py` — contrato do payload e sanitização (NaN → `null`)
- `src/stonks/config.py` — paths e leitura manual do `.env`
- `src/stonks/cache.py` — cache dos JSONs em `data/cache/` (TTL 1 h)
- `tests/` — suíte mínima (contrato, P&L, proveniência, mock determinístico)
- `tools/macos/` — `main.swift` + `make-app.sh` que geram o `Stonks.app` (ícone no Dock)
- `web/` — `index.html`, `theme.css`, `app.js`; `app.js` concentra a UI
- `data/` — `universe.csv` é entrada editável; `cache/`, `web/data.json` e
  `web/series/<TICKER>.json` são gerados (um arquivo de velas por ativo, baixado sob
  demanda na aba Ativos).

## Convenções

- Python 3.12+, `from __future__ import annotations`, type hints, stdlib + numpy/pandas/httpx.
- Textos de UI, comentários e mensagens em português.
- `build.py` concentra a montagem do JSON; cálculos pertencem a `analytics.py`/`portfolio.py`, chamadas HTTP a `sources.py`.
- Sempre preserve o modo `mock` funcionando: é o padrão e não pode depender de rede.
- Campos ausentes em vez de zeros falsos (score ignora componente sem dado).
- Cripto usa PTAX para converter para BRL; `class` ∈ `acao`, `etf`, `crypto`, `cash`.
- A aba Dados é o editor principal da carteira, com as linhas salvas no `localStorage` do
  navegador e recálculo pelo `serve`.
- A aba IR processa o arquivo da B3 somente no `serve`, em memória; o cálculo fica em
  `ir.py` e não entra no `web/data.json`.
- Capturas de tela (screenshots) de testes locais vão em `.tmp/screenshots/` (gitignored);
  nunca na raiz do repo nem em `web/`.
- Não adicione dependências de front-end, bundler ou CDN: o ECharts já está vendorizado.
