/* Stonks — painel local. Sem framework: estado + render + ECharts. */

const $ = (sel) => document.querySelector(sel);
const nf = (v, d = 2) =>
  Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = (v) => "R$ " + nf(v);

const CLASS_LABEL = { acao: "Ação", etf: "ETF", crypto: "Cripto", cash: "Caixa" };
const FNG_LABEL = {
  "Extreme Fear": "medo extremo",
  Fear: "medo",
  Neutral: "neutro",
  Greed: "ganância",
  "Extreme Greed": "ganância extrema",
};
const PALETTE = ["#7dd3fc", "#34d399", "#fbbf24", "#a78bfa", "#f87171", "#94a3b8"];

const state = {
  data: null,
  view: "carteira",
  asset: null,
  breakdown: "classe",
  binance: { hideDust: true },
  sort: { key: "score", dir: -1 },
  filter: { q: "", klass: "all", above200: false },
};

let chartInstance = null;
let breakdownChart = null;

/* ---------- utils ---------- */

const signCls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "dim");
const withSign = (v, d = 2, suffix = "") => (v > 0 ? "+" : "") + nf(v, d) + suffix;
const pct = (v, d = 2) => withSign(v, d, "%");
const money = (v, cur) => (cur === "US$" ? "US$ " : "R$ ") + nf(v);
const cls = (k) => CLASS_LABEL[k] || k;
const arrow = (v) => (v > 0 ? "▲" : v < 0 ? "▼" : "·");
const signedBrl = (v, d = 2) =>
  (v > 0 ? "+" : v < 0 ? "−" : "") + "R$ " + nf(Math.abs(v), d);
const pctArrow = (v, d = 2) =>
  `<span class="${signCls(v)}">${arrow(v)} ${pct(v, d)}</span>`;
const brlArrow = (v, d = 2) =>
  `<span class="${signCls(v)}">${arrow(v)} ${signedBrl(v, d)}</span>`;
const tip = (text) => `<span class="q" data-tip="${text}" tabindex="0">?</span>`;

function hue(value) {
  let h = 0;
  for (const ch of value) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

const COIN_GLYPH = {
  BTC: "₿", ETH: "Ξ", BNB: "◆", USDT: "₮", USDC: "$", SOL: "◎",
  XRP: "✕", ADA: "₳", DOGE: "Ð", LTC: "Ł", TRX: "◈", BRL: "R$",
};

function logo(ticker, d) {
  const src = d.logos?.[ticker];
  if (src) return `<img class="logo" src="${src}" alt="" loading="lazy">`;
  const glyph = COIN_GLYPH[ticker];
  const letters = ticker.replace(/[0-9]/g, "").slice(0, 2).toUpperCase() || ticker.slice(0, 2);
  return `<span class="logo mono" style="--h:${hue(ticker)}">${glyph || letters}</span>`;
}

function tickerCell(ticker, name, klass, d) {
  return `<div class="ticker-cell">
    ${logo(ticker, d)}
    <div class="ticker-text">
      <span class="ticker">${ticker}</span>
      <span class="asset-name">${name} · ${cls(klass)}</span>
    </div>
  </div>`;
}

function drawSpark(canvas, values) {
  if (!values || values.length < 2) return;
  const w = 84, h = 26, dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);

  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const x = (i) => (i / (values.length - 1)) * (w - 2) + 1;
  const y = (v) => h - 3 - ((v - min) / span) * (h - 6);
  const up = values[values.length - 1] >= values[0];

  ctx.beginPath();
  values.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.strokeStyle = up ? "#34d399" : "#f87171";
  ctx.lineWidth = 1.3;
  ctx.stroke();

  ctx.lineTo(x(values.length - 1), h);
  ctx.lineTo(x(0), h);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, up ? "rgba(52,211,153,.20)" : "rgba(248,113,113,.20)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fill();
}

function table(head, rows, opts = {}) {
  return `<table>
    <thead><tr>${head.join("")}</tr></thead>
    <tbody>${rows.join("")}</tbody>
  </table>`;
}

/* ---------- cabeçalho ---------- */

function renderMeta(d) {
  const badge = $("#source-badge");
  badge.textContent = d.source === "mock" ? "simulado" : "ao vivo";
  badge.className = "badge" + (d.source === "mock" ? "" : " live");

  const ts = new Date(d.generated_at);
  const when = ts.toLocaleString("pt-BR", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  });
  $("#meta").innerHTML = [
    when,
    `PTAX ${nf(d.meta.ptax, 3)}`,
    `F&G ${d.meta.fear_greed} · ${FNG_LABEL[d.meta.fear_greed_label] || d.meta.fear_greed_label}`,
    `Selic ${nf(d.meta.selic, 1)}%`,
    `${d.meta.universe} ativos monitorados`,
  ].map((t) => `<span>${t}</span>`).join("");

  $("#generated").textContent = "gerado em " + when;

  if (d.meta.notices.length) {
    const notice = $("#notice");
    notice.hidden = false;
    notice.textContent = d.meta.notices.join(" ");
  }
}

/* ---------- hero ---------- */

function renderHero(d) {
  const t = d.portfolio.totals;
  const r = d.portfolio.risk;
  $("#hero").innerHTML = `
    <div>
      <div class="label">Patrimônio ${tip("Valor de mercado atual de todas as posições, convertido para reais pelo PTAX.")}</div>
      <div class="value">${brl(t.value_brl)}</div>
      <div class="sub">
        <span class="${signCls(t.pnl_brl)}">${arrow(t.pnl_brl)} ${signedBrl(t.pnl_brl)} (${pct(t.pnl_pct)})</span>
        desde o custo · <span class="${signCls(t.day_pnl_brl)}">hoje ${arrow(t.day_pnl_brl)} ${signedBrl(t.day_pnl_brl)}</span>
      </div>
    </div>
    <div class="hero-stat"><div class="label">Hoje ${tip("Variação de valor desde o fechamento anterior, em reais.")}</div><b class="${signCls(t.day_pnl_brl)}">${arrow(t.day_pnl_brl)} ${signedBrl(t.day_pnl_brl)}</b></div>
    <div class="hero-stat"><div class="label">Vol anual ${tip("Volatilidade dos retornos diários anualizada (252 pregões). Mede o quanto o patrimônio oscila.")}</div><b>${nf(r.vol_annual, 1)}%</b></div>
    <div class="hero-stat"><div class="label">Max drawdown ${tip("Maior queda percentual do patrimônio desde um topo anterior.")}</div><b class="${signCls(r.max_drawdown)}">${pct(r.max_drawdown, 1)}</b></div>`;
}

/* ---------- carteira ---------- */

function renderPositions(d) {
  const head = [
    "<th>Ativo</th>",
    `<th class='num'>Preço ${tip("Cotação mais recente do ativo, na moeda original.")}</th>`,
    `<th class='num hide-sm'>Preço médio ${tip("Custo médio por unidade pago nas compras, incluindo o câmbio quando aplicável.")}</th>`,
    `<th class='num hide-sm'>60d ${tip("Variação de preço nos últimos 60 dias.")}</th>`,
    `<th class='num'>Valorização ${tip("Lucro ou prejuízo em reais e em percentual sobre o custo de aquisição.")}</th>`,
    `<th class='num hide-sm'>Peso ${tip("Participação da posição no patrimônio total.")}</th>`,
    `<th class='num'>Valor ${tip("Valor de mercado atual da posição em reais.")}</th>`,
  ];
  const rows = d.portfolio.positions.map((p) => `
    <tr ${d.assets[p.ticker] ? `class="clickable" data-asset="${p.ticker}"` : ""}>
      <td>${tickerCell(p.ticker, p.name, p.class, d)}</td>
      <td class="num">${money(p.price, p.currency === "USDT" ? "US$" : "R$")}</td>
      <td class="num hide-sm dim">${money(p.avg_price, p.currency === "USDT" ? "US$" : "R$")}</td>
      <td class="num hide-sm"><canvas class="spark" data-spark="${p.ticker}"></canvas></td>
      <td class="num">
        ${brlArrow(p.pnl_brl)}
        <span class="asset-name ${signCls(p.pnl_pct)}">${arrow(p.pnl_pct)} ${pct(p.pnl_pct)}</span>
      </td>
      <td class="num hide-sm dim">${nf(p.weight, 1)}%</td>
      <td class="num">${brl(p.value_brl)}</td>
    </tr>`).join("");

  $("#positions").innerHTML = `
    <div class="panel-title"><h2>Posições</h2></div>
    <div class="positions-body">
      <div class="positions-table">${table(head, [rows])}</div>
      <aside class="positions-comp">
        <div class="panel-title">
          <h2>Composição ${tip("Peso de cada classe ou de cada posição no patrimônio. O mesmo toggle não altera a tabela de posições.")}</h2>
        </div>
        <div class="seg">
          <button class="${state.breakdown === "detalhe" ? "" : "active"}" data-breakdown="classe">Por classe</button>
          <button class="${state.breakdown === "detalhe" ? "active" : ""}" data-breakdown="detalhe">Por entrada</button>
        </div>
        <div id="breakdown-chart" class="breakdown-chart"></div>
        <div id="breakdown-legend" class="breakdown-legend"></div>
      </aside>
    </div>`;

  d.portfolio.positions.forEach((p) => {
    const canvas = document.querySelector(`[data-spark="${p.ticker}"]`);
    if (canvas) drawSpark(canvas, p.spark);
  });

  renderBreakdownChart(d);
}

function scenarioRows(scen) {
  const list = Object.entries(scen).map(([h, v]) => ({ h: Number(h), ...v }));
  const maxAbs = Math.max(...list.flatMap((s) => [Math.abs(s.p10), Math.abs(s.p90)]), 1);
  return list.map((s) => {
    const left = 50 + (s.p10 / maxAbs) * 48;
    const width = ((s.p90 - s.p10) / maxAbs) * 48;
    return `<tr>
      <td class="dim" style="width:34px">${s.h}d</td>
      <td style="width:46%">
        <div class="rangebar"><i style="left:${left}%;width:${Math.max(width, 2)}%"></i><u style="left:50%"></u></div>
      </td>
      <td class="num">
        <span class="faint">${withSign(s.p10, 1)}</span>
        <span class="${signCls(s.p50)}">${withSign(s.p50, 1)}</span>
        <span class="faint">${withSign(s.p90, 1)}</span>
        <span class="asset-name">${brl(s.p50_price)} em ${s.h}d · ${nf(s.prob_up, 0)}% de alta</span>
      </td>
    </tr>`;
  }).join("");
}

function renderPortScenarios(d) {
  $("#port-scenarios").innerHTML = `
    <div class="panel-title">
      <h2>Cenários da carteira ${tip("Faixa histórica de retornos do patrimônio com os pesos atuais. P10 é o cenário pessimista, P90 o otimista; P50 é a mediana.")}</h2>
      <span class="hint">P10 · P50 · P90</span>
    </div>
    <table><tbody>${scenarioRows(d.portfolio.scenarios)}</tbody></table>
    <p class="faint" style="font-size:10.5px;margin:12px 0 0">
      Distribuição histórica dos retornos com os pesos atuais. Não é previsão.
    </p>`;
}

function renderBreakdownChart(d) {
  const detail = state.breakdown === "detalhe";
  const items = detail
    ? d.portfolio.positions.map((p) => ({ label: p.ticker, name: p.name, value: p.value_brl, weight: p.weight }))
    : d.portfolio.breakdown.map((b) => ({ label: b.label, name: b.label, value: b.value, weight: b.weight }));

  breakdownChart?.dispose();
  breakdownChart = echarts.init($("#breakdown-chart"));

  breakdownChart.setOption({
    animation: false,
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      backgroundColor: "rgba(18,21,26,.96)",
      borderColor: "#232833",
      padding: [8, 10],
      textStyle: { color: "#e6e9ef", fontSize: 11, fontFamily: "SF Mono, monospace" },
      formatter: (p) => `<b>${p.name}</b><br/>${brl(p.value)} · ${nf(p.percent, 1)}%`,
    },
    series: [{
      type: "pie",
      radius: ["54%", "86%"],
      center: ["50%", "50%"],
      itemStyle: { borderColor: "#12151a", borderWidth: 2 },
      label: { show: false },
      emphasis: { scaleSize: 4 },
      data: items.map((it, i) => ({
        name: it.label,
        value: it.value,
        itemStyle: { color: PALETTE[i % PALETTE.length] },
      })),
    }],
  });

  $("#breakdown-legend").innerHTML = items.map((it, i) => `
    <span class="legend-item">
      <i style="background:${PALETTE[i % PALETTE.length]}"></i>${it.label}
      <span class="faint">${nf(it.weight, 1)}%</span>
    </span>`).join("");

  document.querySelectorAll("[data-breakdown]").forEach((b) =>
    b.classList.toggle("active", b.dataset.breakdown === state.breakdown));
}

function renderPortfolioDetail(d) {
  const r = d.portfolio.risk;
  const e = d.portfolio.exposure;

  $("#portfolio-detail").innerHTML = `
    <div class="grid-2" style="margin-top:0">
      <div>
        <div class="panel-title"><h2>Risco ${tip("Métricas calculadas sobre o histórico de retornos da carteira com os pesos atuais.")}</h2></div>
        <dl class="kv">
          <dt>Volatilidade anual ${tip("Oscilação anualizada do patrimônio. Quanto maior, mais volátil.")}</dt><dd>${nf(r.vol_annual, 1)}%</dd>
          <dt>Max drawdown ${tip("Maior queda desde um topo, em percentual.")}</dt><dd class="neg">${pct(r.max_drawdown, 1)}</dd>
          <dt>VaR 95% (1 dia) ${tip("Perda estimada em um dia ruim (5% dos casos), em reais.")}</dt><dd class="neg">${brl(r.var95_1d_brl)}</dd>
          <dt>VaR 95% ${tip("Mesma perda estimada, agora em percentual do patrimônio.")}</dt><dd>${pct(r.var95_1d_pct, 2)}</dd>
          <dt>Concentração (HHI) ${tip("Índice de concentração: quanto mais alto, mais o patrimônio depende de poucas posições.")}</dt><dd>${nf(r.hhi, 3)} · ${r.concentration}</dd>
        </dl>
      </div>
      <div>
        <div class="panel-title"><h2>Exposição ${tip("Parcela do patrimônio exposta a cada tipo de risco.")}</h2></div>
        <dl class="kv">
          <dt>Cripto ${tip("Peso de ativos cripto no patrimônio total.")}</dt><dd>${nf(e.crypto, 1)}%</dd>
          <dt>Ativos em dólar ${tip("Cripto e ativos dolarizados, como IVVB11 e GOLD11.")}</dt><dd>${nf(e.usd_linked, 1)}%</dd>
          <dt>Caixa ${tip("Parcela não investida, mantida em caixa.")}</dt><dd>${nf(100 - d.portfolio.totals.invested_weight, 1)}%</dd>
          <dt>Ativos na carteira</dt><dd>${d.portfolio.positions.length}</dd>
          <dt>PTAX ${tip("Câmbio dólar/reais usado para converter ativos em US$.")}</dt><dd>${nf(d.meta.ptax, 3)}</dd>
        </dl>
      </div>
    </div>`;
}

/* ---------- ativos ---------- */

function renderChips(d) {
  $("#asset-chips").innerHTML = Object.values(d.assets).map((a) => `
    <button class="chip ${a.ticker === state.asset ? "active" : ""}" data-chip="${a.ticker}">
      ${logo(a.ticker, d)} ${a.ticker} <span class="faint">${nf(a.price, 2)}</span>
    </button>`).join("");
}

function renderAssetHead(a) {
  const m = a.metrics;
  const fx = a.currency === "US$" ? ` · ${brl(a.price_brl)}` : "";
  $("#asset-head").innerHTML = `
    <div class="asset-head">
      <div>
        <div class="sym">
          <span class="head-logo">${logo(a.ticker, state.data)}</span>
          ${a.ticker}
          <span class="tag ${m.trend.toLowerCase()}">${m.trend}</span>
          <span class="tag">${cls(a.class)}</span>
        </div>
        <div class="px">${money(m.price, a.currency)}
          <small class="${signCls(m.day_change)}">${arrow(m.day_change)} ${pct(m.day_change)} hoje</small>
        </div>
        <div class="faint" style="font-size:11px;margin-top:4px">
          ${a.name}${fx} · ${a.currency === "US$" ? "US$ 1 = R$ " + nf(state.data.meta.ptax, 3) : "B3"}
        </div>
      </div>
      <div style="display:flex;gap:28px;align-items:center">
        <div>
          <div class="label" style="margin-bottom:8px">Leitura ${tip("Indicadores de tendência e momento calculados sobre o histórico de preços.")}</div>
          <div class="kv" style="gap:4px 16px">
            <dt>RSI 14 ${tip("Índice de força relativa (0–100). Acima de 70 sugere sobrecompra; abaixo de 30, sobrevenda.")}</dt><dd>${nf(m.rsi, 1)}</dd>
            <dt>vs SMA200 ${tip("Distância do preço atual em relação à média móvel de 200 dias.")}</dt><dd class="${signCls(m.price - m.sma200)}">${arrow(m.price - m.sma200)} ${pct((m.price / m.sma200 - 1) * 100)}</dd>
            <dt>da máxima 52s ${tip("Queda desde o maior preço das últimas 52 semanas.")}</dt><dd class="neg">${pct(m.dd_from_high, 1)}</dd>
          </div>
        </div>
        <div>
          <div class="score-ring" style="--pct:${a.score.total}"><b>${a.score.total}</b></div>
          <div class="score-caption">${a.score.label} ${tip("Score de 0 a 100 combinando tendência, momento, valor e qualidade. Não é recomendação.")}</div>
        </div>
      </div>
    </div>`;
}

function renderAssetChart(a) {
  const el = $("#asset-chart");
  chartInstance?.dispose();
  chartInstance = echarts.init(el);

  const c = a.candles;
  const dates = c.map((r) => r[0]);
  const ohlc = c.map((r) => [r[1], r[4], r[2], r[3]]);
  const last = c.length - 1;
  const lastClose = c[last][4];
  const hs = state.data.horizons;
  const base = new Date(dates[last] + "T00:00:00");
  const future = hs.map((h) => {
    const d = new Date(base);
    d.setDate(d.getDate() + h);
    return d.toISOString().slice(0, 10);
  });
  const x = [...dates, ...future];
  const pad = new Array(last).fill(null);
  const sc = a.scenarios;
  const p10 = [...pad, lastClose, ...hs.map((h) => sc[h].p10_price)];
  const band = [...pad, 0, ...hs.map((h) => sc[h].p90_price - sc[h].p10_price)];
  const p50 = [...pad, lastClose, ...hs.map((h) => sc[h].p50_price)];

  const axisCommon = {
    axisLine: { lineStyle: { color: "#1e232b" } },
    axisTick: { show: false },
    axisLabel: { color: "#5d6673", fontSize: 10, fontFamily: "SF Mono, monospace" },
    splitLine: { lineStyle: { color: "#151920" } },
  };

  chartInstance.setOption({
    animation: false,
    backgroundColor: "transparent",
    grid: [
      { left: 6, right: 58, top: 18, height: "58%" },
      { left: 6, right: 58, top: "76%", height: "12%" },
    ],
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: "#232833" } },
    tooltip: {
      trigger: "axis",
      backgroundColor: "rgba(18,21,26,.96)",
      borderColor: "#232833",
      padding: [8, 10],
      textStyle: { color: "#e6e9ef", fontSize: 11, fontFamily: "SF Mono, monospace" },
      formatter: (params) => {
        const i = params[0].dataIndex;
        if (i > last) {
          const h = hs[i - last - 1];
          const s = sc[h];
          return `<b>${future[i - last - 1]}</b> · cenário ${h}d<br/>
            P90 ${money(s.p90_price, a.currency)}<br/>
            P50 ${money(s.p50_price, a.currency)}<br/>
            P10 ${money(s.p10_price, a.currency)}`;
        }
        const row = c[i];
        return `<b>${row[0]}</b><br/>
          ab ${money(row[1], a.currency)} · fe ${money(row[4], a.currency)}<br/>
          máx ${money(row[2], a.currency)} · mín ${money(row[3], a.currency)}`;
      },
    },
    xAxis: [
      { type: "category", data: x, boundaryGap: true, gridIndex: 0, ...axisCommon, axisLabel: { ...axisCommon.axisLabel, show: false }, splitLine: { show: false } },
      { type: "category", data: x, boundaryGap: true, gridIndex: 1, ...axisCommon, splitLine: { show: false }, axisLabel: { ...axisCommon.axisLabel, formatter: (v) => v.slice(8, 10) + "/" + v.slice(5, 7) } },
    ],
    yAxis: [
      { scale: true, gridIndex: 0, position: "right", ...axisCommon, axisLine: { show: false } },
      { scale: true, gridIndex: 1, position: "right", show: false },
    ],
    dataZoom: [{ type: "inside", xAxisIndex: [0, 1], start: 68, end: 100 }],
    series: [
      {
        type: "candlestick",
        data: ohlc,
        xAxisIndex: 0,
        yAxisIndex: 0,
        itemStyle: {
          color: "#34d399", color0: "#f87171",
          borderColor: "#34d399", borderColor0: "#f87171",
        },
      },
      {
        name: "SMA50", type: "line", data: a.sma50, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", smooth: false, lineStyle: { width: 1, color: "#7dd3fc", opacity: 0.75 }, silent: true,
      },
      {
        name: "SMA200", type: "line", data: a.sma200, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", smooth: false, lineStyle: { width: 1, color: "#a78bfa", opacity: 0.7 }, silent: true,
      },
      {
        name: "P10", type: "line", data: p10, stack: "fan", xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { opacity: 0 }, silent: true,
        markLine: {
          silent: true, symbol: "none",
          data: [{ xAxis: dates[last] }],
          lineStyle: { color: "#2a313b", type: "dashed" },
          label: { show: false },
        },
      },
      {
        name: "P10–P90", type: "line", data: band, stack: "fan", xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { opacity: 0 },
        areaStyle: { color: "rgba(125,211,252,.12)" }, silent: true,
      },
      {
        name: "P50", type: "line", data: p50, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: "#7dd3fc", opacity: 0.8 }, silent: true,
      },
      {
        type: "bar", data: c.map((r) => r[5]), xAxisIndex: 1, yAxisIndex: 1,
        itemStyle: { color: (p) => (c[p.dataIndex][4] >= c[p.dataIndex][1] ? "rgba(52,211,153,.35)" : "rgba(248,113,113,.35)") },
      },
    ],
  });
}

function renderAssetCards(a) {
  const m = a.metrics;
  const parts = a.score.parts.map((p) => `
    <div class="score-part">
      <span>${p.name}</span>
      <span class="num ${p.points ? "" : "faint"}">${nf(p.points, 0)}/${p.max}</span>
      <div class="bar"><i style="width:${(p.points / p.max) * 100}%"></i></div>
      <span class="why">${p.why}</span>
    </div>`).join("");

  const fund = a.fundamentals;
  const fundRows = fund ? [
    [`P/L ${tip("Preço dividido pelo lucro por ação. Quanto menor, mais barato em relação ao lucro.")}`, fund.pl],
    [`P/VP ${tip("Preço dividido pelo valor patrimonial por ação.")}`, fund.pvp],
    [`DY ${tip("Dividend yield: dividendos pagos nos últimos 12 meses sobre o preço.")}`, fund.dy && nf(fund.dy, 1) + "%"],
    [`ROE ${tip("Retorno sobre o patrimônio líquido: lucro sobre o capital próprio.")}`, fund.roe && nf(fund.roe, 1) + "%"],
    [`Payout ${tip("Parcela do lucro distribuída como dividendos.")}`, fund.payout && nf(fund.payout, 0) + "%"],
    [`NPL 90d ${tip("Empréstimos com atraso acima de 90 dias (bancos).")}`, fund.npl && nf(fund.npl, 1) + "%"],
    [`Basileia ${tip("Índice de capital regulatório do banco.")}`, fund.basileia && nf(fund.basileia, 1) + "%"],
    [`Receita (a/a) ${tip("Crescimento da receita em relação ao ano anterior.")}`, fund.crescimento_receita && pct(fund.crescimento_receita, 1)],
  ].filter(([, v]) => v !== null && v !== undefined && v !== false)
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")
    : `<dt class="faint" style="grid-column:1/-1">${a.fundamentals_reason}</dt>`;

  const metricRows = [
    [`Vol 30d ${tip("Volatilidade anualizada dos últimos 30 dias.")}`, nf(m.vol30, 1) + "%"],
    [`Vol 90d ${tip("Volatilidade anualizada dos últimos 90 dias.")}`, nf(m.vol90, 1) + "%"],
    [`ATR ${tip("Average True Range: oscilação média diária em percentual do preço.")}`, nf(m.atr_pct, 2) + "%"],
    [`RSI 14 ${tip("Força relativa de 0 a 100; acima de 70 é sobrecompra, abaixo de 30 sobrevenda.")}`, nf(m.rsi, 1)],
    [`MACD hist. ${tip("Histograma do MACD: positivo indica momento de alta, negativo de baixa.")}`, withSign(m.macd_hist, 3)],
    [`30 dias ${tip("Retorno de preço no último mês.")}`, pctArrow(m.ret_30d)],
    [`12 meses ${tip("Retorno de preço nos últimos 12 meses.")}`, pctArrow(m.ret_365d)],
    [`Máx 52s ${tip("Maior preço das últimas 52 semanas.")}`, money(m.high52, a.currency)],
    [`Mín 52s ${tip("Menor preço das últimas 52 semanas.")}`, money(m.low52, a.currency)],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");

  const scenRows = Object.entries(a.scenarios).map(([h, s]) => `
    <tr>
      <td class="dim">${h} dias</td>
      <td class="num faint">${money(s.p10_price, a.currency)}</td>
      <td class="num">${money(s.p50_price, a.currency)}</td>
      <td class="num faint">${money(s.p90_price, a.currency)}</td>
      <td class="num ${s.prob_up >= 50 ? "pos" : "neg"}">${nf(s.prob_up, 0)}%</td>
      <td class="num faint hide-sm">${withSign(s.p50, 1)}%</td>
    </tr>`).join("");

  const an = a.fundamental_analysis;
  const analysisPanel = an ? `
    <div class="panel" style="margin-top:16px">
      <div class="panel-title"><h2>Análise dos fundamentos</h2><span class="hint">regras sobre os números acima</span></div>
      <p class="analysis-verdict ${an.tone}">${an.headline}</p>
      <ul class="analysis">${an.bullets.map((b) => `<li class="${b.tone}">${b.text}</li>`).join("")}</ul>
    </div>` : "";

  $("#asset-cards").innerHTML = `
    <div class="grid-3" style="margin-top:0">
      <div class="panel">
        <div class="panel-title"><h2>Indicadores</h2></div>
        <dl class="kv">${metricRows}</dl>
      </div>
      <div class="panel">
        <div class="panel-title"><h2>Score</h2><span class="hint">${a.score.total}/100</span></div>
        <div class="score-parts">${parts}</div>
      </div>
      <div class="panel">
        <div class="panel-title"><h2>Fundamentos</h2><span class="hint">${a.fundamentals ? (state.data.source === "mock" ? "simulado" : "fundamentus") : "—"}</span></div>
        <dl class="kv">${fundRows}</dl>
      </div>
    </div>
    ${analysisPanel}
    <div class="panel" style="margin-top:16px">
      <div class="panel-title"><h2>Cenários por horizonte ${tip("Faixa de preço provável segundo a distribuição histórica de retornos. P10 é o pessimista, P90 o otimista.")}</h2><span class="hint">retornos históricos · ${Object.values(a.scenarios)[0]?.samples ?? 0} amostras no curto prazo</span></div>
      ${table(
        ["Horizonte", "<th class='num'>P10</th>", "<th class='num'>P50</th>", "<th class='num'>P90</th>", "<th class='num'>Prob. alta</th>", "<th class='num hide-sm'>Mediana</th>"],
        [scenRows]
      )}
    </div>`;
}

function renderAsset(d) {
  const a = d.assets[state.asset];
  if (!a) return;
  renderChips(d);
  renderAssetHead(a);
  renderAssetChart(a);
  renderAssetCards(a);
}

/* ---------- scanner ---------- */

function renderScannerToolbar(d) {
  const k = state.filter.klass;
  $("#scanner-toolbar").innerHTML = `
    <input class="search" id="scan-q" placeholder="filtrar por ticker ou nome" value="${state.filter.q}">
    <div class="chips" style="margin:0">
      ${["all", "acao", "etf", "crypto"].map((c) => `
        <button class="chip ${k === c ? "active" : ""}" data-class="${c}">
          ${c === "all" ? "Todos" : c === "acao" ? "Ações" : c === "etf" ? "ETFs" : "Cripto"}
        </button>`).join("")}
      <label class="toggle">
        <input type="checkbox" id="scan-200" ${state.filter.above200 ? "checked" : ""}>
        acima da SMA200
      </label>
    </div>`;
}

function scannerRows(d) {
  const { q, klass, above200 } = state.filter;
  let rows = d.scan.filter((s) => {
    if (klass !== "all" && s.class !== klass) return false;
    if (above200 && !s.above_sma200) return false;
    if (q && !(s.ticker + " " + s.name).toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });
  const { key, dir } = state.sort;
  rows.sort((a, b) => {
    const va = a[key], vb = b[key];
    if (typeof va === "string") return va.localeCompare(vb) * dir;
    return ((va ?? -Infinity) - (vb ?? -Infinity)) * dir;
  });

  if (!rows.length) return `<tr><td colspan="9" class="empty">Nenhum ativo com esses filtros.</td></tr>`;

  return rows.map((s) => `
    <tr ${d.assets[s.ticker] ? `class="clickable" data-asset="${s.ticker}"` : ""}>
      <td>${tickerCell(s.ticker, s.name, s.class, d)}</td>
      <td class="num">${money(s.price, s.currency)}</td>
      <td class="num">${pctArrow(s.day_change)}</td>
      <td class="num hide-sm">${pctArrow(s.ret_30d)}</td>
      <td><span class="tag ${s.trend.toLowerCase()}">${s.trend}</span></td>
      <td class="num">${nf(s.rsi, 0)}</td>
      <td class="num hide-sm">${s.dy != null ? nf(s.dy, 1) + "%" : "—"}</td>
      <td class="num hide-sm">${s.pl != null ? nf(s.pl, 1) : "—"}</td>
      <td class="num">
        <span class="mini-score">
          <span class="bar"><i style="width:${s.score}%"></i></span>
          <span>${nf(s.score, 0)}</span>
        </span>
      </td>
    </tr>`).join("");
}

function renderScanner(d) {
  renderScannerToolbar(d);
  const cols = [
    ["ticker", "Ativo", ""],
    ["price", "Preço", "num"],
    ["day_change", "Dia", "num"],
    ["ret_30d", "30d", "num hide-sm"],
    ["trend", "Tendência", ""],
    ["rsi", "RSI", "num"],
    ["dy", "DY", "num hide-sm"],
    ["pl", "P/L", "num hide-sm"],
    ["score", "Score", "num"],
  ];
  const colTips = {
    rsi: tip("Força relativa de 0 a 100."),
    dy: tip("Dividend yield dos últimos 12 meses."),
    pl: tip("Preço sobre lucro; menor costuma indicar desconto."),
    score: tip("Score de 0 a 100 por tendência, momento, valor e qualidade."),
  };
  const head = cols.map(([key, label, klass]) => {
    const arrow = state.sort.key === key ? `<span class="arrow">${state.sort.dir > 0 ? "↑" : "↓"}</span>` : "";
    return `<th class="sortable ${klass}" data-sort="${key}">${label}${colTips[key] || ""}${arrow}</th>`;
  });

  $("#scanner-table").innerHTML = `
    <div class="panel-title">
      <h2>Triagem</h2>
      <span class="hint">${d.scan.length} ativos · ordenado por ${state.sort.key}</span>
    </div>
    ${table(head, [scannerRows(d)])}
    <p class="faint" style="font-size:10.5px;margin:14px 0 0">
      Score combina tendência (40), momentum (25), valor/desconto (20) e qualidade (15).
      Triagem quantitativa, não recomendação.
    </p>`;
}

/* ---------- binance ---------- */

const qtyFmt = (v) => Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 8 });
const priceFmt = (v) => nf(v, v < 0.01 ? 8 : v < 1 ? 4 : 2);
const signedUsd = (v, d = 2) =>
  (v > 0 ? "+" : v < 0 ? "−" : "") + "US$ " + nf(Math.abs(v), d);
const usdArrow = (v) => `<span class="${signCls(v)}">${v ? arrow(v) + " " : ""}${signedUsd(v)}</span>`;

function renderBinance(d) {
  const b = d.binance;
  const summary = $("#binance-summary");
  const holdings = $("#binance-holdings");

  if (!b || !b.ok) {
    summary.innerHTML = `
      <div class="panel-title"><h2>Conta Binance</h2><span class="hint">spot · somente leitura</span></div>
      <p class="faint" style="margin:0">${b?.reason || "Sem dados da Binance."}</p>`;
    holdings.hidden = true;
    return;
  }
  holdings.hidden = false;

  const when = new Date(b.fetched_at).toLocaleString("pt-BR", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  });
  const top = b.assets[0];
  const earn = b.assets.filter((a) => a.earn);
  const earnTotal = earn.reduce((sum, a) => sum + a.value_usdt, 0);
  const pnl = b.pnl_usdt == null
    ? `<span class="dim">valorização indisponível</span>`
    : `<span class="${signCls(b.pnl_usdt)}">${arrow(b.pnl_usdt)} ${signedUsd(b.pnl_usdt)}${b.pnl_pct == null ? "" : ` (${pct(b.pnl_pct)})`}</span>
       estimado desde o custo`;
  summary.innerHTML = `
    <div class="panel-title">
      <h2>Conta Binance</h2>
      <span class="hint">spot + earn · somente leitura · lida em ${when}</span>
    </div>
    <div class="hero" style="padding:0;border:0;grid-template-columns:minmax(200px,1.5fr) repeat(4,auto)">
      <div>
        <div class="label">Total na Binance</div>
        <div class="value">US$ ${nf(b.total_usdt)}</div>
        <div class="sub">${b.assets.length} ativos · ${pnl} · <span class="${signCls(b.day_pnl_usdt)}">hoje ${arrow(b.day_pnl_usdt)} ${signedUsd(b.day_pnl_usdt)}</span></div>
      </div>
      <div class="hero-stat"><div class="label">Valorização ${tip("Diferença entre o valor atual e o custo médio estimado pelo histórico de trades. Ativos sem histórico ficam de fora.")}</div><b class="${signCls(b.pnl_usdt)}">${b.pnl_usdt == null ? "—" : `${arrow(b.pnl_usdt)} ${signedUsd(b.pnl_usdt)}`}</b></div>
      <div class="hero-stat"><div class="label">Hoje ${tip("Variação de valor desde o fechamento anterior, em dólar.")}</div><b class="${signCls(b.day_pnl_usdt)}">${arrow(b.day_pnl_usdt)} ${signedUsd(b.day_pnl_usdt)}</b></div>
      <div class="hero-stat"><div class="label">Maior posição</div><b>${top ? `${top.asset} · ${nf(top.weight, 1)}%` : "—"}</b></div>
      <div class="hero-stat"><div class="label">Em Earn</div><b>US$ ${nf(earnTotal)}</b></div>
    </div>`;

  const head = [
    "<th>Ativo</th>",
    "<th class='num hide-sm'>Quantidade</th>",
    "<th class='num'>Preço</th>",
    `<th class='num hide-sm'>Preço médio ${tip("Custo médio estimado pelo histórico de trades. Depósitos, P2P e transferências não entram.")}</th>`,
    `<th class='num hide-sm'>60d ${tip("Curva de preço dos últimos 60 dias; o número ao lado mostra a variação no período.")}</th>`,
    `<th class='num'>Valorização ${tip("Lucro ou prejuízo em dólar e em percentual sobre o custo médio estimado.")}</th>`,
    "<th class='num hide-sm'>Peso</th>",
    "<th class='num'>Valor</th>",
  ];
  const list = state.binance.hideDust
    ? b.assets.filter((a) => a.value_usdt >= 0.01)
    : b.assets;
  const hidden = b.assets.length - list.length;
  const rows = list.length
    ? list.map((a, i) => `
      <tr>
        <td>
          <div class="ticker-cell">
            ${logo(a.asset, d)}
            <div class="ticker-text">
              <span class="ticker">${a.asset}${a.earn ? ' <span class="tag">Earn</span>' : ""}</span>
              <span class="asset-name">${a.earn ? "Simple Earn" : "Spot"}</span>
            </div>
          </div>
        </td>
        <td class="num hide-sm">${qtyFmt(a.qty)}</td>
        <td class="num">US$ ${priceFmt(a.price_usdt)}</td>
        <td class="num hide-sm dim">${a.avg_price_usdt ? "US$ " + priceFmt(a.avg_price_usdt) : "—"}</td>
        <td class="num hide-sm">
          <div style="display:flex;align-items:center;gap:8px;justify-content:flex-end">
            <canvas class="spark" data-spark-binance="${i}" title="${a.ret_60d == null ? "sem histórico" : `60d ${pct(a.ret_60d)}`}"></canvas>
            <span class="asset-name ${signCls(a.ret_60d)}">${a.ret_60d == null ? "—" : `${arrow(a.ret_60d)} ${pct(a.ret_60d)}`}</span>
          </div>
        </td>
        <td class="num">
          ${a.pnl_usdt == null
            ? `<span class="dim">—</span>`
            : `${usdArrow(a.pnl_usdt)}
               <span class="asset-name ${signCls(a.pnl_pct)}">${arrow(a.pnl_pct)} ${pct(a.pnl_pct)}</span>`}
        </td>
        <td class="num hide-sm dim">${nf(a.weight, 1)}%</td>
        <td class="num">US$ ${nf(a.value_usdt)}</td>
      </tr>`).join("")
    : `<tr><td colspan="8" class="empty">Nenhuma posição acima do filtro.</td></tr>`;

  const unpriced = b.unpriced?.length
    ? `<p class="faint" style="font-size:10.5px;margin:10px 0 0">
        Sem par USDT (fora do total): ${b.unpriced.join(", ")}.
      </p>`
    : "";

  holdings.innerHTML = `
    <div class="panel-title">
      <h2>Posições spot e earn</h2>
      <label class="toggle">
        <input type="checkbox" id="binance-dust" ${state.binance.hideDust ? "checked" : ""}>
        ocultar &lt; US$ 0,01${hidden ? ` (${hidden})` : ""}
      </label>
    </div>
    ${table(head, [rows])}
    <p class="faint" style="font-size:10.5px;margin:14px 0 0">
      Saldos spot e Simple Earn (LD*) lidos da API da Binance, em dólar (USDT). Preço médio e
      valorização são estimados pelo histórico de trades (myTrades, até 1.000 por par);
      depósitos, P2P e transferências não entram no custo. Aba independente da Carteira
      (portfolio.csv), não entra no cálculo de risco.
    </p>
    ${unpriced}`;

  holdings.querySelectorAll("[data-spark-binance]").forEach((canvas) => {
    const a = list[Number(canvas.dataset.sparkBinance)];
    if (a) drawSpark(canvas, a.spark);
  });
}

/* ---------- navegação ---------- */

function setView(view) {
  state.view = view;
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  if (view === "ativos") requestAnimationFrame(() => chartInstance?.resize());
  if (view === "carteira") requestAnimationFrame(() => breakdownChart?.resize());
}

function openAsset(ticker) {
  if (!state.data.assets[ticker]) return;
  state.asset = ticker;
  setView("ativos");
  renderAsset(state.data);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function bindEvents() {
  document.addEventListener("click", (ev) => {
    const tab = ev.target.closest("[data-view]");
    if (tab) return setView(tab.dataset.view);

    const chip = ev.target.closest("[data-chip]");
    if (chip) {
      state.asset = chip.dataset.chip;
      return renderAsset(state.data);
    }

    const assetRow = ev.target.closest("[data-asset]");
    if (assetRow) return openAsset(assetRow.dataset.asset);

    const sort = ev.target.closest("[data-sort]");
    if (sort) {
      const key = sort.dataset.sort;
      state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : -1 };
      return renderScanner(state.data);
    }

    const klass = ev.target.closest("[data-class]");
    if (klass) {
      state.filter.klass = klass.dataset.class;
      return renderScanner(state.data);
    }

    const breakdown = ev.target.closest("[data-breakdown]");
    if (breakdown) {
      state.breakdown = breakdown.dataset.breakdown;
      return renderBreakdownChart(state.data);
    }
  });

  document.addEventListener("input", (ev) => {
    if (ev.target.id === "scan-q") {
      state.filter.q = ev.target.value;
      const pos = ev.target.selectionStart;
      renderScanner(state.data);
      const input = $("#scan-q");
      input.focus();
      input.setSelectionRange(pos, pos);
    }
  });

  document.addEventListener("change", (ev) => {
    if (ev.target.id === "scan-200") {
      state.filter.above200 = ev.target.checked;
      renderScanner(state.data);
    }
    if (ev.target.id === "binance-dust") {
      state.binance.hideDust = ev.target.checked;
      renderBinance(state.data);
    }
  });

  window.addEventListener("resize", () => {
    chartInstance?.resize();
    breakdownChart?.resize();
  });

  window.addEventListener("hashchange", () => {
    const view = location.hash.replace("#", "");
    if (["carteira", "binance", "ativos", "scanner"].includes(view) && view !== state.view) setView(view);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, textarea")) return;
    const map = { 1: "carteira", 2: "binance", 3: "ativos", 4: "scanner" };
    if (map[ev.key]) setView(map[ev.key]);
  });
}

/* ---------- boot ---------- */

async function init() {
  try {
    const resp = await fetch("data.json?v=" + Date.now());
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const d = await resp.json();
    state.data = d;
    state.asset = Object.keys(d.assets)[0];

    renderMeta(d);
    renderHero(d);
    renderPositions(d);
    renderPortScenarios(d);
    renderPortfolioDetail(d);
    renderBinance(d);
    renderAsset(d);
    renderScanner(d);
    bindEvents();

    const hash = location.hash.replace("#", "");
    if (["carteira", "binance", "ativos", "scanner"].includes(hash)) setView(hash);
  } catch (err) {
    $("#hero").innerHTML = `<div class="empty">
      Não foi possível carregar <code>data.json</code>.<br>
      Rode <code>uv run stonks build</code> e recarregue. (${err.message})
    </div>`;
  }
}

init();
