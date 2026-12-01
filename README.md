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
uv run stonks serve --watch  # reconstrói ao editar data/universe.csv
```

A fonte também pode vir do ambiente: `STONKS_SOURCE=mock|live` no `.env` ou na linha de
comando. O `--live` do subcomando tem precedência.

Sem fonte ao vivo, tudo é **simulado**: séries determinísticas geradas localmente, com aviso
visível na página. `--live` usa Yahoo Finance (B3), `data-api.binance.vision` (cripto),
BCB (PTAX) e alternative.me (Fear & Greed) — todas sem chave. A primeira execução ao vivo
leva ~90 s; depois o cache de 1 h em `data/cache/` acelera. Se um provedor falhar, o ativo
aparece marcado como **simulado** e a posição correspondente fica fora do P&L.

## App do macOS

```bash
./tools/macos/make-app.sh    # gera ~/Applications/Stonks.app
open ~/Applications/Stonks.app
```

O app não tem janela: ao abrir, ele sobe o `stonks serve` como processo filho, abre o
painel no navegador e fica no Dock como ponto de retorno (clicar no ícone reabre o painel).
Um servidor que já esteja na 8787 é adotado em vez de duplicado; se a porta estiver ocupada
por outro programa, aparece um alerta e nada é encerrado. Sair do app (`⌘Q`, "Sair do
Stonks") encerra o servidor junto — é o mesmo gesto de fechar o Stonks.

O app aponta para este repositório em vez de empacotar o Python, então `git pull` já
atualiza o painel. Rode o script de novo só se `tools/macos/main.swift` mudar. Logs em
`~/Library/Logs/stonks.log` (rotaciona em 1 MB); arraste o app para o Dock para deixá-lo
à mão.

## Site público

https://ftuyama.github.io/stonks/ é publicado pelo GitHub Pages via
`.github/workflows/pages.yml`, que roda `uv run stonks build` (mock) e publica `web/`.
Sem `.env` no CI, o site mostra sempre dados simulados; as abas Dados e IR ficam
indisponíveis porque as APIs de recálculo só existem no `serve` local. Um push no `main`
republica.

## Carteira

A carteira é montada na aba **Dados** do painel e fica salva no `localStorage` deste
navegador. Até você salvar a sua, o painel usa uma carteira de exemplo embutida.

`class` ∈ `acao`, `etf`, `crypto`, `cash`. Preços em `USDT` são convertidos para BRL pelo
PTAX do dia; o custo em reais de cripto usa o PTAX atual (simplificação — o ideal é a taxa
da data da compra).

## Aba Dados

A aba **Dados** é onde você preenche a carteira: adiciona, edita e remove posições na tabela
e salva. As linhas ficam no `localStorage` deste navegador; o painel recalcula na hora via
servidor local (`serve`). O `uv run stonks build` usa a carteira de exemplo; para ver a
carteira salva, use `serve`.

A validação é feita pelo servidor: ticker, classe e moeda válidos, quantidade e preço médio
não negativos e sem tickers repetidos.

**Exportar** baixa as linhas visíveis como JSON (backup do `localStorage`); **Importar** lê
esse arquivo de volta para o editor, e o rascunho só vale depois de **Salvar**. Útil para
trocar de navegador ou guardar uma cópia antes de mexer na carteira.

A aba **Carteira** guarda um ponto por dia do patrimônio no `localStorage` e desenha a
evolução no gráfico depois do segundo dia de uso; o histórico é local, não vai para o
`data.json`.

## Aba IR

A aba **IR** estima o imposto sobre vendas de ações, units, ETFs (inclusive de renda fixa),
BDRs e FIIs a partir do extrato de negociações da B3. Ela só funciona no `serve` local: o
arquivo é enviado ao servidor Python, processado em memória e não sai da sua máquina. No site
público, o upload fica indisponível.

Exporte em **Investidor → Extratos e Informativos → Negociação → Exportar** e arraste o
`.xlsx` ou `.csv` para a aba. O cálculo usa o preço médio ponderado das compras, casa o day
trade por FIFO (mesmo ativo, mesmo dia e corretora) e aplica as regras para pessoa física:

- ações à vista: isenção quando as vendas do mês ficam em até R$ 20.000; acima disso, 15%
  sobre o lucro do mês;
- units: 15%, sem isenção; não entram no limite das ações;
- ETFs e BDRs: 15%, sem isenção;
- ETFs de renda fixa: IR retido na fonte (25%, 20% ou 15% conforme o PMRC do fundo), fora do
  DARF 6015;
- FIIs: 20%, sem isenção;
- day trade: 20%, apurado separado, com IRRF de 1% sobre o resultado positivo de cada dia;
- prejuízo compensa lucros futuros da mesma modalidade;
- DARF código 6015, vencendo no último dia útil do mês seguinte; abaixo de R$ 10, acumula,
  inclusive para o ano seguinte.

O IRRF de 0,005% (swing) e 1% (day trade) é deduzido do imposto do mês; o saldo não usado
até dezembro vai para a declaração anual, não para o DARF de janeiro.

A B3 exporta no máximo 12 meses por arquivo. Desdobramentos, grupamentos e bonificações
ficam na aba **Movimentação** e não entram neste cálculo; se o histórico começar depois das
compras, o app avisa quais ativos ficaram sem posição. O tipo é inferido pelo ticker (com
lista de ETFs e units conhecidos) e pode ser corrigido na tabela; a escolha fica salva neste
navegador. Em **Ajustes opcionais** você informa prejuízo acumulado anterior por modalidade.
O link **Gerar no Sicalc** abre a emissão oficial.

O export da B3 não traz corretagem, emolumentos nem IRRF retido, então o resultado é uma
estimativa: o cálculo projeta o IRRF pelas alíquotas publicadas, mas não os custos.
Não substitui a apuração de um contador.

## Universo do scanner

`data/universe.csv` define os 75 ativos monitorados (Ibovespa, ETFs, cripto e moedas).
Acrescentar linhas basta. As moedas (`class` `moeda`, ex.: `USDBRL`) vêm do Yahoo no
formato `USDBRL=X`, aparecem no Scanner e abrem o gráfico ao clicar.

## Credenciais (opcionais)

Copie `.env.example` para `.env`:

- `BRAPI_TOKEN` — opcional. Fundamentos vêm do fundamentus.com.br (P/L, P/VP, DY, ROE,
  payout e crescimento de receita), que não exige token; a brapi entra como fallback se o
  fundamentus falhar. O plano gratuito da brapi expõe só P/L.
- `STONKS_SOURCE` — `mock` (padrão) ou `live`; equivale ao `--live` do comando.
- `BINANCE_API_KEY` / `BINANCE_API_SECRET` — leem os saldos spot na aba **Binance**,
  separada da carteira da aba Dados. Use chave somente leitura (Enable Reading), sem trade nem
  saque.

Nunca use chaves com permissão de trade ou saque.

## Conta Binance

A aba **Binance** lê os saldos spot pela API assinada (chave somente leitura) e fica
separada da carteira da aba Dados: não entra em P&L, alocação nem risco. Todos os valores são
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
  ir.py          # importação da B3 e cálculo de IR/DARF
  schema.py      # contrato e sanitização do payload
  build.py       # monta web/data.json e web/series/
  cli.py         # build | serve
tests/           # pytest dos cálculos e do contrato do payload
tools/macos/     # main.swift + make-app.sh do Stonks.app (ícone no Dock)
web/
  index.html, theme.css, app.js, vendor/echarts.min.js
data/
  universe.csv, cache/
```

Testes e lint (o CI roda os dois em cada push):

```bash
uv run pytest -q
uv run ruff check .
```

Nada aqui é recomendação de investimento.
