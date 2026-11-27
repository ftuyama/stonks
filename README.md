# Stonks

Painel local para acompanhar a carteira e triar ativos da B3 e cripto.
Motor em Python gera `web/data.json`; a página é HTML/CSS/JS com ECharts vendorizado,
sem build de front-end e sem chamadas externas no navegador.

## Começar

```bash
uv sync
uv run stonks serve          # gera data.json, abre http://127.0.0.1:8787
```

A raiz abre uma página inicial que resume o painel; o logo no topo volta para ela e as
abas levam direto a cada seção.

Outros comandos:

```bash
uv run stonks build          # só gera web/data.json
uv run stonks build --live   # usa as APIs públicas (B3, Binance, PTAX, F&G)
uv run stonks serve --watch  # reconstrói ao editar data/*.csv
```

Sem `--live`, tudo é **simulado**: séries determinísticas geradas localmente, com aviso
visível na página. `--live` usa Yahoo Finance (B3), `data-api.binance.vision` (cripto),
BCB (PTAX) e alternative.me (Fear & Greed) — todas sem chave. A primeira execução ao vivo
leva ~90 s; depois o cache de 1 h em `data/cache/` acelera.

## Carteira

`data/portfolio.csv`:

```csv
ticker,class,qty,avg_price,currency
BBAS3,acao,300,24.10,BRL
BTCUSDT,crypto,0.045,52000,USDT
USDT,cash,1200,1.00,USDT
```

O arquivo é local e está no `.gitignore`. Copie o exemplo versionado para começar:

```bash
cp data/portfolio.example.csv data/portfolio.csv
```

Sem o arquivo, o painel usa `data/portfolio.example.csv`.

`class` ∈ `acao`, `etf`, `crypto`, `cash`. Preços em `USDT` são convertidos para BRL pelo
PTAX do dia; o custo em reais de cripto usa o PTAX atual (simplificação — o ideal é a taxa
da data da compra).

## Aba Dados

A aba **Dados** é só o editor da carteira: você adiciona, edita e remove posições na tabela e
salva. As linhas ficam no `localStorage` deste navegador; o painel recalcula na hora via
servidor local (`serve`). `data/portfolio.csv` serve de carga inicial e continua sendo usado
pelo `build` da linha de comando — o editor não grava no arquivo.

A validação é feita pelo servidor: ticker, classe e moeda válidos, quantidade e preço médio
não negativos e sem tickers repetidos.

## Universo do scanner

`data/universe.csv` define os 68 ativos monitorados (Ibovespa, ETFs e cripto).
Acrescentar linhas basta.

## Credenciais (opcionais)

Copie `.env.example` para `.env`:

- `BRAPI_TOKEN` — opcional. Fundamentos vêm do fundamentus.com.br (P/L, P/VP, DY, ROE,
  payout e crescimento de receita), que não exige token; a brapi entra como fallback se o
  fundamentus falhar. O plano gratuito da brapi expõe só P/L.
- `BINANCE_API_KEY` / `BINANCE_API_SECRET` — leem os saldos spot na aba **Binance**,
  separada da carteira do CSV. Use chave somente leitura (Enable Reading), sem trade nem
  saque.

Nunca use chaves com permissão de trade ou saque.

## Conta Binance

A aba **Binance** lê os saldos spot pela API assinada (chave somente leitura) e fica
separada da carteira do CSV: não entra em P&L, alocação nem risco. Todos os valores são
exibidos em dólar (USDT); o saldo em BRL é convertido pelo PTAX apenas para entrar no
total em US$. Posições de Simple Earn (`LD*`) aparecem como **Earn**, e um checkbox
oculta saldos abaixo de US$ 0,01. Cache de 5 min.

Além de quantidade, preço, peso e valor, a tabela mostra preço médio, a curva de 60 dias
com a variação do período e a valorização de cada ativo. O preço médio é **estimado** a
partir do histórico de trades (`/api/v3/myTrades`, até 1.000 negociações por par, cache
de 1 h) com custo médio ponderado. Depósitos, P2P e transferências não aparecem em
`myTrades`: ativos vindos dessas origens podem ficar sem custo ou com custo incompleto,
e nesses casos a valorização é omitida em vez de inventada.

## Como ler os números

- **Cenários (3/7/15/30/90 dias)**: percentis P10/P50/P90 dos retornos históricos
  sobrepostos naquele horizonte, com probabilidade de alta. É distribuição do passado,
  não previsão. O leque no gráfico cobre P10–P90.
- **Score 0–100**: tendência 40 (preço vs SMA200, SMA50 vs SMA200, inclinação), momentum
  25 (RSI, MACD, retorno 30d), valor/desconto 20, qualidade 15 (ROE, payout, NPL).
  Componentes sem dado saem da conta em vez de virar zero.
- **Regime**: Alta/Baixa quando preço, SMA50/SMA200 e inclinação concordam; senão Lateral.
- **Risco da carteira**: vol anualizada, max drawdown, VaR 95% 1 dia e HHI, calculados
  sobre os retornos históricos com os pesos atuais.

## Estrutura

```
src/stonks/
  sources.py     # mock determinístico + Yahoo/Binance/BCB/F&G/brapi
  analytics.py   # indicadores, regime, score, cenários
  portfolio.py   # posições, P&L, alocação, risco
  build.py       # monta web/data.json
  cli.py         # build | serve
web/
  index.html, theme.css, app.js, vendor/echarts.min.js
data/
  portfolio.example.csv, universe.csv, cache/
```

Nada aqui é recomendação de investimento.
