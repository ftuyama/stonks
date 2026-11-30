/* Stonks — painel local. Sem framework: estado + render + ECharts. */

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = (v, d = 2) =>
  Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = (v) => "R$ " + nf(v);

const CLASS_LABEL = { acao: "Ação", etf: "ETF", crypto: "Cripto", moeda: "Moeda", cash: "Caixa" };
const FNG_LABEL = {
  "Extreme Fear": "medo extremo",
  Fear: "medo",
  Neutral: "neutro",
  Greed: "ganância",
  "Extreme Greed": "ganância extrema",
};
const PALETTE = ["#7dd3fc", "#34d399", "#fbbf24", "#a78bfa", "#f87171", "#94a3b8"];
// Intervalos dos candles. 1H/4H vêm dos candles intradiários; 1D usa o diário
// e 1W/1M agregam o diário no navegador.
const INTERVALS = ["1h", "4h", "1d", "1w", "1m"];
// Colunas de retorno do scanner.
const SCAN_RETURNS = [
  ["day_change", "1D"],
  ["ret_7d", "7D"],
  ["ret_30d", "30D"],
];
const VIEWS = ["home", "carteira", "binance", "ativos", "scanner", "dados"];
const POS_CLASSES = ["acao", "etf", "crypto", "cash"];
const POS_CURRENCIES = ["BRL", "USDT"];
const POS_STORAGE = "stonks.portfolio.v1";
const CHART_STORAGE = "stonks.chart.v1";

const state = {
  data: null,
  view: "home",
  asset: null,
  breakdown: "classe",
  binance: { hideDust: true },
  sort: { key: "score", dir: -1 },
  filter: { q: "", klass: "all", above200: false, trend: "all", minScore: 0 },
  combo: { open: false, active: 0, query: "" },
  interval: "1d",
  horizon: 30,
  chartHeight: null,
  showAvgPrice: true,
  indicators: { sma50: true, sma200: true, ema21: true, bb: false, macd: false, rsi: false, stoch: false },
  dados: {
    rows: [],
    available: true,
    busy: false,
    dirty: false,
    local: false,
    message: "",
    error: "",
  },
};

let chartInstance = null;
let chartAvgPrice = null;
let breakdownChart = null;
let binanceChart = null;
let scanCount = 0;
let echartsLoading = null;
const renderedViews = new Set();

/* O ECharts pesa ~1 MB: só entra em cena quando uma tela com gráfico é aberta. */
function loadEcharts() {
  if (window.echarts) return Promise.resolve();
  echartsLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "vendor/echarts.min.js";
    script.onload = () => resolve();
    script.onerror = () => {
      echartsLoading = null;
      reject(new Error("não foi possível carregar o ECharts"));
    };
    document.head.append(script);
  });
  return echartsLoading;
}

/* ---------- utils ---------- */

const signCls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "dim");
const withSign = (v, d = 2, suffix = "") => (v > 0 ? "+" : "") + nf(v, d) + suffix;
const pct = (v, d = 2) => withSign(v, d, "%");
const money = (v, cur) => (cur === "US$" ? "US$ " : "R$ ") + nf(v, Math.abs(v) < 1 ? 4 : 2);
const cls = (k) => CLASS_LABEL[k] || k;
const arrow = (v) => (v > 0 ? "▲" : v < 0 ? "▼" : "·");
const signedBrl = (v, d = 2) =>
  (v > 0 ? "+" : v < 0 ? "−" : "") + "R$ " + nf(Math.abs(v), d);
const pctArrow = (v, d = 2) =>
  `<span class="${signCls(v)}">${arrow(v)} ${pct(v, d)}</span>`;
const brlArrow = (v, d = 2) =>
  `<span class="${signCls(v)}">${arrow(v)} ${signedBrl(v, d)}</span>`;
const tip = (text) => `<span class="q" data-tip="${text}" tabindex="0">?</span>`;
const statTile = (label, value, klass = "", help = "") =>
  `<div class="stat"><div class="label">${label}${help ? tip(help) : ""}</div><b class="${klass}">${value}</b></div>`;
const ringColor = (v) => (v >= 70 ? "#34d399" : v < 40 ? "#f87171" : "#7dd3fc");
const scoreBand = (v) => (v >= 70 ? "high" : v >= 45 ? "mid" : "low");

function hue(value) {
  let h = 0;
  for (const ch of value) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

const COIN_GLYPH = {
  BTC: "₿", ETH: "Ξ", BNB: "◆", USDT: "₮", USDC: "$", SOL: "◎",
  XRP: "✕", ADA: "₳", DOGE: "Ð", LTC: "Ł", TRX: "◈", BRL: "R$",
  USDBRL: "$", EURBRL: "€", GBPBRL: "£", JPYBRL: "¥", CHFBRL: "₣",
  CADBRL: "C$", AUDBRL: "A$",
};

function logo(ticker, d) {
  const src = d.logos?.[ticker];
  if (src) return `<img class="logo" src="${src}" alt="" loading="lazy">`;
  const glyph = COIN_GLYPH[ticker];
  const letters = ticker.replace(/[0-9]/g, "").slice(0, 2).toUpperCase() || ticker.slice(0, 2);
  return `<span class="logo mono" style="--h:${hue(ticker)}">${glyph || letters}</span>`;
}

function tickerCell(ticker, name, klass, d) {
  const subtitle = name && name !== ticker ? `${name} · ${cls(klass)}` : cls(klass);
  return `<div class="ticker-cell">
    ${logo(ticker, d)}
    <div class="ticker-text">
      <span class="ticker">${ticker}</span>
      <span class="asset-name">${subtitle}</span>
    </div>
  </div>`;
}

function drawSpark(canvas, values, w = 84, h = 26) {
  const dpr = window.devicePixelRatio || 1;
  // Sem série (caixa, por exemplo) o canvas precisa do tamanho mesmo assim, senão
  // fica no padrão 300×150 e estica a coluna.
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
  if (!values || values.length < 2) return;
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

function table(head, rows) {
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
    `<span class="status-item"><span class="live-dot"></span>Atualizado ${when}</span>`,
    `<span class="status-item"><b>Dólar PTAX</b> ${nf(d.meta.ptax, 3)}${tip("Cotação oficial do dólar usada para converter os ativos em dólar para reais.")}</span>`,
    `<span class="status-item"><b>Medo/Ganância</b> ${d.meta.fear_greed} · ${FNG_LABEL[d.meta.fear_greed_label] || d.meta.fear_greed_label}${tip("Índice Fear & Greed do mercado cripto, de 0 a 100: valores baixos indicam medo e valores altos, ganância.")}</span>`,
    `<span class="status-item"><b>Selic</b> ${nf(d.meta.selic, 1)}%</span>`,
    `<span class="status-item"><b>${d.meta.universe}</b> ativos monitorados</span>`,
  ].join("");

  $("#generated").textContent = "gerado em " + when;

  const notice = $("#notice");
  notice.hidden = !d.meta.notices.length;
  if (d.meta.notices.length) notice.textContent = d.meta.notices.join(" ");
}

/* ---------- homepage ---------- */

function renderHome(d) {
  const p = d.portfolio;
  const t = p.totals;
  const stats = $("#home-stats");

  if (stats) {
    stats.innerHTML = `
      <div class="home-stat"><span>Patrimônio</span><b>${brl(t.value_brl)}</b></div>
      <div class="home-stat"><span>Resultado</span><b class="${signCls(t.pnl_pct)}">${pct(t.pnl_pct)}</b></div>
      <div class="home-stat"><span>Ativos monitorados</span><b>${d.meta.universe}</b></div>
    `;
  }

  const tape = $("#home-tape");
  if (tape) {
    const items = (d.scan || []).slice(0, 16).map((a) => `
      <span class="tape-item"><b>${esc(a.ticker)}</b><em class="${signCls(a.day_change)}">${pct(a.day_change)}</em></span>
    `).join("");
    tape.innerHTML = items + items;
  }

  const preview = $("#home-preview");
  if (!preview) return;

  const r = p.risk || {};
  const total = t.value_brl || 1;
  const alloc = (p.allocation || []).slice(0, 3);
  const holdings = [...(p.positions || [])].sort((a, b) => b.value_brl - a.value_brl).slice(0, 3);
  const risk = (v, digits) => (v == null ? "—" : nf(v, digits) + "%");

  preview.innerHTML = `
    <div class="pv-head">
      <div>
        <span class="pv-label">Patrimônio</span>
        <b class="pv-value">${brl(t.value_brl)}</b>
      </div>
      <span class="pv-pill ${signCls(t.pnl_pct)}">${arrow(t.pnl_pct)} ${nf(Math.abs(t.pnl_pct))}%</span>
    </div>
    <div class="pv-alloc">
      <div class="pv-alloc-head"><span>Alocação</span><span>por classe</span></div>
      <div class="pv-stack">${alloc.map((a, i) => `
        <i style="width:${Math.max(2, a.weight)}%;background:${PALETTE[i % PALETTE.length]}"></i>
      `).join("")}</div>
      <div class="pv-legend">${alloc.map((a, i) => `
        <span><i style="background:${PALETTE[i % PALETTE.length]}"></i>${esc(a.label)} <b>${nf(a.weight, 1)}%</b></span>
      `).join("")}</div>
    </div>
    <div class="pv-divider"></div>
    <div class="pv-holdings">
      ${holdings.map((h) => `
        <div class="pv-holding">
          ${logo(h.ticker, d)}
          <span class="pv-ticker">${esc(h.ticker)}</span>
          <span class="pv-weight">${nf((h.value_brl / total) * 100, 1)}%</span>
          <canvas class="pv-spark"></canvas>
        </div>
      `).join("")}
    </div>
    <div class="pv-divider"></div>
    <div class="pv-risk">
      <div><span>Vol. anual</span><b>${risk(r.vol_annual, 1)}</b></div>
      <div><span>VaR 95% 1d</span><b>${risk(r.var95_1d_pct == null ? null : Math.abs(r.var95_1d_pct), 2)}</b></div>
      <div><span>Queda máxima</span><b>${risk(r.max_drawdown == null ? null : Math.abs(r.max_drawdown), 1)}</b></div>
    </div>
  `;

  preview.querySelectorAll(".pv-spark").forEach((canvas, i) => {
    drawSpark(canvas, holdings[i]?.spark, 92, 26);
  });
}

/* ---------- hero ---------- */

function renderHero(d) {
  const t = d.portfolio.totals;
  const r = d.portfolio.risk;
  $("#hero").innerHTML = `
    <div class="hero-main">
      <div class="label">Patrimônio total ${tip("Valor de mercado atual de todas as posições, convertido para reais pelo PTAX.")}</div>
      <div class="value">${brl(t.value_brl)}</div>
      <div class="hero-delta">
        <div class="delta-row">
          <span class="delta-pill ${signCls(t.pnl_brl)}">${arrow(t.pnl_brl)} ${signedBrl(t.pnl_brl)} <em>${pct(t.pnl_pct)}</em></span>
          <span class="faint">desde o custo</span>
        </div>
        <div class="delta-row">
          <span class="delta-pill ${signCls(t.day_pnl_brl)}">${arrow(t.day_pnl_brl)} ${signedBrl(t.day_pnl_brl)}</span>
          <span class="faint">hoje</span>
        </div>
      </div>
    </div>
    <div class="hero-stats">
      ${statTile("Hoje", signedBrl(t.day_pnl_brl), signCls(t.day_pnl_brl), "Variação de valor desde o fechamento anterior, em reais.")}
      ${statTile("Volatilidade anual", `${nf(r.vol_annual, 1)}%`, "", "Volatilidade dos retornos diários anualizada (252 pregões). Mede o quanto o patrimônio oscila.")}
      ${statTile("Max drawdown", pct(r.max_drawdown, 1), "neg", "Maior queda percentual do patrimônio desde um topo anterior.")}
      ${statTile("VaR 95% · 1 dia", signedBrl(r.var95_1d_brl), "neg", "Perda estimada em um dia ruim (5% dos casos), em reais.")}
    </div>`;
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
    "<th class='chev-col'></th>",
  ];
  const rows = d.portfolio.positions.map((p) => `
    <tr ${d.assets[p.ticker] ? `class="clickable" data-asset="${p.ticker}"` : ""}>
      <td class="td-p-ticker">${tickerCell(p.ticker, p.name, p.class, d)}</td>
      <td class="num td-p-price">${money(p.price, p.currency === "USDT" ? "US$" : "R$")}</td>
      <td class="num hide-sm dim">${money(p.avg_price, p.currency === "USDT" ? "US$" : "R$")}</td>
      <td class="num hide-sm"><canvas class="spark" data-spark="${p.ticker}"></canvas></td>
      <td class="num td-p-pnl">
        ${brlArrow(p.pnl_brl)}
        <span class="asset-name ${signCls(p.pnl_pct)}">${pct(p.pnl_pct)}</span>
      </td>
      <td class="num hide-sm dim">
        <span class="weight"><span class="track"><i style="width:${p.weight}%"></i></span>${nf(p.weight, 1)}%</span>
      </td>
      <td class="num td-p-value">${brl(p.value_brl)}</td>
      <td class="chev-col">${d.assets[p.ticker] ? '<span class="chev">›</span>' : ""}</td>
    </tr>`).join("");

  $("#positions").innerHTML = `
    <div class="positions-body">
      <div class="positions-table">
        <div class="panel-title"><h2>Posições</h2></div>
        ${table(head, [rows])}
      </div>
      <aside class="positions-comp">
        <div class="panel-title">
          <h2>Composição ${tip("Peso de cada classe ou de cada posição no patrimônio. O toggle não altera a tabela de posições.")}</h2>
          <div class="seg">
            <button class="${state.breakdown === "detalhe" ? "" : "active"}" data-breakdown="classe" title="Por classe" aria-label="Por classe">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                <circle cx="8" cy="8" r="6"/>
                <path d="M8 2v6h6"/>
              </svg>
            </button>
            <button class="${state.breakdown === "detalhe" ? "active" : ""}" data-breakdown="detalhe" title="Por entrada" aria-label="Por entrada">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                <path d="M6.5 4h7.5M6.5 8h7.5M6.5 12h7.5"/>
                <circle cx="3" cy="4" r="0.9" fill="currentColor" stroke="none"/>
                <circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none"/>
                <circle cx="3" cy="12" r="0.9" fill="currentColor" stroke="none"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="donut-wrap">
          <div id="breakdown-chart" class="breakdown-chart"></div>
          <div class="donut-center"><span>Total</span><b>${brl(d.portfolio.totals.value_brl)}</b></div>
        </div>
        <div id="breakdown-legend" class="breakdown-legend"></div>
      </aside>
    </div>`;

  d.portfolio.positions.forEach((p) => {
    const canvas = document.querySelector(`[data-spark="${p.ticker}"]`);
    if (canvas) drawSpark(canvas, p.spark);
  });

  renderBreakdownChart(d);
}

function scenarioCards(scen, valueFmt, { selectable = false, selected = null } = {}) {
  const list = Object.entries(scen).map(([h, v]) => ({ h: Number(h), ...v }));
  const maxAbs = Math.max(...list.flatMap((s) => [Math.abs(s.p10), Math.abs(s.p90)]), 1);
  return list.map((s) => {
    const left = 50 + (s.p10 / maxAbs) * 48;
    const width = ((s.p90 - s.p10) / maxAbs) * 48;
    const body = `
      <div class="sc-head">
        <span class="sc-h">${s.h} dias</span>
        <span class="sc-prob ${s.prob_up >= 55 ? "pos" : s.prob_up <= 45 ? "neg" : "dim"}" title="Percentual de dias históricos que terminaram em alta neste horizonte">${nf(s.prob_up, 0)}% alta</span>
      </div>
      <div class="sc-value">${valueFmt(s)}</div>
      <div class="sc-delta ${signCls(s.p50)}">${withSign(s.p50, 1)}% na mediana</div>
      <div class="rangebar"><i style="left:${left}%;width:${Math.max(width, 2)}%"></i><u style="left:50%"></u></div>
      <div class="sc-range"><span>${withSign(s.p10, 1)}%</span><span>${withSign(s.p90, 1)}%</span></div>`;
    if (!selectable) return `<div class="scenario-card">${body}</div>`;
    const on = s.h === Number(selected);
    return `<button type="button" class="scenario-card selectable ${on ? "active" : ""}" data-horizon="${s.h}" aria-pressed="${on}" aria-label="Cenário de ${s.h} dias">
      ${body}
    </button>`;
  }).join("");
}

function scenarioSummary(h, s, a) {
  return `Em <b>${h} dias</b>, 80% dos cenários históricos ficaram entre
    <b>${money(s.p10_price, a.currency)}</b> e <b>${money(s.p90_price, a.currency)}</b>,
    com mediana em <b>${money(s.p50_price, a.currency)}</b> (${withSign(s.p50, 1)}%).
    Em <b>${nf(s.prob_up, 0)}%</b> dos ${nf(s.samples, 0)} casos históricos o ativo subiu.`;
}


function renderPortScenarios(d) {
  $("#port-scenarios").innerHTML = `
    <div class="panel-title">
      <h2>Simulação histórica</h2>
      <span class="hint">onde o patrimônio estaria em cada prazo ${tip("Repete os retornos diários da carteira no passado, com os pesos atuais. A barra vai do 10º ao 90º percentil; o traço é a mediana.")}</span>
    </div>
    <p class="scenario-note">
      Repete os retornos diários históricos da carteira com os pesos atuais. A barra mostra a faixa
      entre os 10% piores e os 10% melhores resultados; o traço é a mediana.
    </p>
    <div class="scenario-grid">${scenarioCards(d.portfolio.scenarios, (s) => brl(s.p50_price))}</div>`;
}

function selectHorizon(h) {
  const a = state.data?.assets[state.asset];
  const s = a?.scenarios?.[String(h)];
  if (!s) return;
  state.horizon = h;
  document.querySelectorAll("#asset-cards [data-horizon]").forEach((b) => {
    const on = Number(b.dataset.horizon) === h;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const detail = $("#scenario-detail");
  if (detail) detail.innerHTML = scenarioSummary(h, s, a);
}


function renderBreakdownChart(d) {
  if (!window.echarts) return loadEcharts().then(() => renderBreakdownChart(d)).catch(() => {});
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
      backgroundColor: "rgba(20,25,34,.97)",
      borderColor: "rgba(255,255,255,.13)",
      padding: [8, 11],
      textStyle: { color: "#eef1f6", fontSize: 11.5, fontFamily: "inherit" },
      formatter: (p) => `<b>${p.name}</b><br/>${brl(p.value)} · ${nf(p.percent, 1)}%`,
    },
    series: [{
      type: "pie",
      radius: ["56%", "88%"],
      center: ["50%", "50%"],
      startAngle: 90,
      itemStyle: { borderColor: "#0f1218", borderWidth: 2 },
      label: { show: false },
      emphasis: { scaleSize: 5 },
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

  document.querySelectorAll("[data-breakdown]").forEach((b) => {
    const on = b.dataset.breakdown === state.breakdown;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function renderPortfolioDetail(d) {
  const r = d.portfolio.risk;
  const e = d.portfolio.exposure;
  const t = d.portfolio.totals;
  const cash = Math.max(0, 100 - t.invested_weight);
  const hhi = r.hhi ?? 0;
  const top = d.portfolio.positions[0];

  $("#portfolio-detail").innerHTML = `
    <div class="panel-title">
      <h2>Diversificação</h2>
      <span class="hint">concentração e exposição com os pesos atuais ${tip("Calculado sobre as posições da carteira. Não inclui a aba Binance.")}</span>
    </div>
    <div class="risk-grid">
      <div class="risk-stat">
        <span>Concentração ${tip("Índice HHI (Herfindahl-Hirschman): soma dos quadrados dos pesos. Quanto mais perto de 1, mais concentrada a carteira.")}</span>
        <b>${nf(hhi, 3)}</b>
        <small>${r.concentration || "—"}</small>
        <div class="hhi-scale"><i style="left:${Math.min(hhi * 100, 100)}%"></i></div>
      </div>
      <div class="risk-stat"><span>Maior posição</span><b>${top ? `${top.ticker} · ${nf(top.weight, 1)}%` : "—"}</b><small>${top ? top.name : "sem posições"}</small></div>
      <div class="risk-stat"><span>Ativos em dólar</span><b>${nf(e.usd_linked, 1)}%</b><small>cripto e exposição internacional</small></div>
      <div class="risk-stat"><span>Caixa</span><b>${nf(cash, 1)}%</b><small>fora do mercado</small></div>
    </div>`;
}

/* ---------- ativos ---------- */

const ASSET_GROUPS = [["acao", "Ações"], ["etf", "ETFs"], ["crypto", "Cripto"], ["moeda", "Moedas"]];

function assetSearchGroups(d, query) {
  const q = query.trim().toLowerCase();
  return ASSET_GROUPS.map(([klass, label]) => ({
    label,
    items: Object.keys(d.assets)
      .filter((t) => d.assets[t].class === klass)
      .filter((t) => !q || `${t} ${d.assets[t].name}`.toLowerCase().includes(q)),
  })).filter((g) => g.items.length);
}

function comboOptionHtml(t, d, active) {
  const a = d.assets[t];
  return `<li role="option" id="combo-opt-${t}" aria-selected="${t === state.asset}"
      class="combo-option${active ? " active" : ""}" data-combo-option="${t}">
    ${logo(t, d)}
    <span class="combo-option-text"><b>${t}</b><small>${a.name}</small></span>
    <span class="combo-option-meta">
      <span>${money(a.metrics.price, a.currency)}</span>
      <small class="${signCls(a.metrics.day_change)}">${arrow(a.metrics.day_change)} ${pct(a.metrics.day_change, 1)}</small>
    </span>
  </li>`;
}

function comboListHtml(d) {
  const groups = assetSearchGroups(d, state.combo.query);
  if (!groups.length) return `<li class="combo-empty">Nenhum ativo encontrado.</li>`;
  let i = 0;
  return groups.map((g) => `
    <li class="combo-group" role="presentation">${g.label}</li>
    ${g.items.map((t) => comboOptionHtml(t, d, i++ === state.combo.active)).join("")}
  `).join("");
}

function comboOptions() {
  return [...document.querySelectorAll("#asset-combo-list [data-combo-option]")];
}

function openCombo() {
  const input = $("#asset-search");
  const list = $("#asset-combo-list");
  if (!input || !list) return;
  state.combo.open = true;
  state.combo.query = "";
  state.combo.active = 0;
  input.value = state.asset;
  input.setAttribute("aria-expanded", "true");
  list.hidden = false;
  list.innerHTML = comboListHtml(state.data);
  input.select();
}

function closeCombo() {
  const input = $("#asset-search");
  const list = $("#asset-combo-list");
  state.combo.open = false;
  input?.setAttribute("aria-expanded", "false");
  input?.removeAttribute("aria-activedescendant");
  if (list) list.hidden = true;
  if (input) input.value = state.asset;
}

function filterCombo(value) {
  const list = $("#asset-combo-list");
  if (!list) return;
  state.combo.query = value === state.asset ? "" : value;
  state.combo.active = 0;
  list.innerHTML = comboListHtml(state.data);
}

function moveCombo(delta) {
  const opts = comboOptions();
  if (!opts.length) return;
  state.combo.active = (state.combo.active + delta + opts.length) % opts.length;
  opts.forEach((el, i) => el.classList.toggle("active", i === state.combo.active));
  const active = opts[state.combo.active];
  active.scrollIntoView({ block: "nearest" });
  $("#asset-search")?.setAttribute("aria-activedescendant", active.id);
}

function chooseCombo(ticker) {
  if (!ticker) return;
  state.asset = ticker;
  closeCombo();
  renderAsset(state.data);
}

function renderChips(d) {
  state.combo.open = false;
  const owned = d.portfolio.positions.map((p) => p.ticker).filter((t) => d.assets[t]);
  const chipHtml = (t) => {
    const a = d.assets[t];
    return `<button class="chip ${t === state.asset ? "active" : ""}" data-chip="${t}" aria-pressed="${t === state.asset}">
      ${logo(t, d)}
      <span class="chip-main">
        <b>${t}</b>
        <small>${money(a.metrics.price, a.currency)}</small>
      </span>
      <span class="chip-delta ${signCls(a.metrics.day_change)}">${arrow(a.metrics.day_change)} ${pct(a.metrics.day_change, 1)}</span>
    </button>`;
  };

  $("#asset-chips").innerHTML = `
    <div class="asset-switch">
      <div class="chips">${owned.map(chipHtml).join("")}</div>
      <div class="picker" id="asset-picker">
        <span class="label" id="asset-picker-label">Explorar</span>
        <div class="combo">
          <input class="combo-input" id="asset-search" type="text" role="combobox"
            aria-autocomplete="list" aria-expanded="false" aria-controls="asset-combo-list"
            aria-labelledby="asset-picker-label" autocomplete="off" spellcheck="false"
            placeholder="Buscar ativo" value="${state.asset}">
          <svg class="combo-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="m4 6 4 4 4-4"/>
          </svg>
          <ul class="combo-list" id="asset-combo-list" role="listbox" aria-labelledby="asset-picker-label" hidden></ul>
        </div>
      </div>
    </div>`;
}

function renderAssetHead(a) {
  const m = a.metrics;
  const fx = a.class === "moeda"
    ? "Câmbio · cotação em reais · Yahoo Finance"
    : a.currency === "US$"
      ? `${brl(a.price_brl)} · US$ 1 = R$ ${nf(state.data.meta.ptax, 3)}`
      : "B3 · negociação em reais";
  const total = nf(a.score.total, 0);
  const showCode = a.name !== a.ticker;
  $("#asset-head").innerHTML = `
    <div class="asset-head">
      <div class="asset-id">
        <div class="asset-topline">
          <span class="head-logo">${logo(a.ticker, state.data)}</span>
          <span class="tag ${m.trend.toLowerCase()}">${m.trend}</span>
          <span class="tag">${cls(a.class)}</span>
          ${showCode ? `<span class="asset-code">${a.ticker}</span>` : ""}
        </div>
        <h1 class="asset-title">${a.name}</h1>
        <div class="asset-price">${money(m.price, a.currency)}
          <small class="${signCls(m.day_change)}">${arrow(m.day_change)} ${pct(m.day_change)} <span class="faint">hoje</span></small>
        </div>
        <div class="asset-sub">${fx}</div>
      </div>
      <div class="asset-side">
        <div class="asset-reading">
          <div class="label">Leitura ${tip("Indicadores de tendência e momento calculados sobre o histórico de preços.")}</div>
          <div class="kv">
            <dt>RSI 14 ${tip("Índice de força relativa (0–100). Acima de 70 sugere sobrecompra; abaixo de 30, sobrevenda.")}</dt>
            <dd>${nf(m.rsi, 1)}</dd>
            <dt>vs SMA200 ${tip("Distância do preço atual em relação à média móvel de 200 dias.")}</dt>
            <dd class="${signCls(m.price - m.sma200)}">${arrow(m.price - m.sma200)} ${pct((m.price / m.sma200 - 1) * 100)}</dd>
            <dt>da máxima 52s ${tip("Queda desde o maior preço das últimas 52 semanas.")}</dt>
            <dd class="neg">${pct(m.dd_from_high, 1)}</dd>
          </div>
        </div>
        <div class="asset-score">
          <div class="score-ring" style="--pct:${a.score.total};--ring:${ringColor(a.score.total)}">
            <b>${total}</b><span>/100</span>
          </div>
          <div class="score-caption">${a.score.label} ${tip("Score de 0 a 100 combinando tendência, momento, valor e qualidade. Não é recomendação.")}</div>
        </div>
      </div>
    </div>`;
}

/* ---------- ativos: indicadores do gráfico ---------- */

const INDICATORS = [
  { key: "sma50", label: "SMA 50", color: "#7dd3fc" },
  { key: "sma200", label: "SMA 200", color: "#a78bfa" },
  { key: "ema21", label: "EMA 21", color: "#fbbf24" },
  { key: "bb", label: "Bollinger", color: "#94a3b8" },
  { key: "macd", label: "MACD", color: "#34d399", panel: true },
  { key: "rsi", label: "RSI", color: "#fbbf24", panel: true },
  { key: "stoch", label: "Stoch 14 3", color: "#f472b6", panel: true },
];

function movingAverage(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

function exponentialAverage(values, n) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (n + 1);
  let prev = null;
  let seed = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    if (prev === null) {
      seed.push(v);
      if (seed.length === n) {
        prev = seed.reduce((a, b) => a + b, 0) / n;
        out[i] = prev;
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function bollingerBands(values, n = 20, mult = 2) {
  const mid = movingAverage(values, n);
  const upper = new Array(values.length).fill(null);
  const lower = new Array(values.length).fill(null);
  const band = new Array(values.length).fill(null);
  for (let i = n - 1; i < values.length; i++) {
    let variance = 0;
    for (let j = i - n + 1; j <= i; j++) variance += (values[j] - mid[i]) ** 2;
    const sd = Math.sqrt(variance / n);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
    band[i] = upper[i] - lower[i];
  }
  return { mid, upper, lower, band };
}

function relativeStrength(values, n = 14) {
  const out = new Array(values.length).fill(null);
  const calc = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const up = Math.max(diff, 0);
    const down = Math.max(-diff, 0);
    if (i <= n) {
      gain += up;
      loss += down;
      if (i === n) {
        gain /= n;
        loss /= n;
        out[i] = calc();
      }
    } else {
      gain = (gain * (n - 1) + up) / n;
      loss = (loss * (n - 1) + down) / n;
      out[i] = calc();
    }
  }
  return out;
}

// SMA que ignora os nulls iniciais (as médias de closes não têm buracos).
function smoothSeries(values, n) {
  const out = new Array(values.length).fill(null);
  const first = values.findIndex((v) => v != null);
  if (first < 0) return out;
  let sum = 0;
  for (let i = first; i < values.length; i++) {
    sum += values[i];
    if (i >= first + n) sum -= values[i - n];
    if (i >= first + n - 1) out[i] = sum / n;
  }
  return out;
}

// Estocástico lento: %K = SMA(14) da posição do close no range, suavizado em 3; %D = SMA(3) do %K.
function stochasticSeries(candles, n = 14, smooth = 3, d = 3) {
  const raw = new Array(candles.length).fill(null);
  for (let i = n - 1; i < candles.length; i++) {
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - n + 1; j <= i; j++) {
      high = Math.max(high, candles[j][2]);
      low = Math.min(low, candles[j][3]);
    }
    raw[i] = high === low ? 50 : ((candles[i][4] - low) / (high - low)) * 100;
  }
  const k = smoothSeries(raw, smooth);
  const dLine = smoothSeries(k, d);
  const j = k.map((v, i) => (v != null && dLine[i] != null ? 3 * v - 2 * dLine[i] : null));
  return { k, d: dLine, j };
}

function macdSeries(values) {
  const ema12 = exponentialAverage(values, 12);
  const ema26 = exponentialAverage(values, 26);
  const dif = values.map((_, i) => (ema12[i] != null && ema26[i] != null ? ema12[i] - ema26[i] : null));
  const dea = exponentialAverage(dif, 9);
  const hist = values.map((_, i) => (dif[i] != null && dea[i] != null ? dif[i] - dea[i] : null));
  return { dif, dea, hist };
}

function renderIndicatorToggles() {
  const host = $("#indicator-toggles");
  if (!host) return;
  host.innerHTML = INDICATORS.map((ind) => {
    const on = Boolean(state.indicators[ind.key]);
    return `<button type="button" class="ind-toggle${on ? " active" : ""}" data-indicator="${ind.key}"
      aria-pressed="${on}" title="${on ? "Ocultar" : "Mostrar"} ${ind.label}">
      <i style="background:${ind.color}"></i>${ind.label}</button>`;
  }).join("");
}

function renderChartConfig() {
  const box = $("#cfg-avg-price");
  if (box) box.checked = state.showAvgPrice;
}

function setAvgPriceVisible(on) {
  state.showAvgPrice = on;
  saveChartPrefs();
  renderChartConfig();
  if (state.data?.assets[state.asset]) renderAssetChart(state.data.assets[state.asset]);
}

function toggleChartConfig() {
  const menu = $("#chart-config-menu");
  const btn = $("#chart-config");
  if (!menu || !btn) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
}

function closeChartConfig() {
  const menu = $("#chart-config-menu");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  $("#chart-config")?.setAttribute("aria-expanded", "false");
}

/* Preferências do gráfico valem para todos os ativos e ficam no navegador. */
function loadChartPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem(CHART_STORAGE) || "null");
    if (!prefs || typeof prefs !== "object") return;
    if (Number.isFinite(prefs.height)) state.chartHeight = Math.round(prefs.height);
    if (INTERVALS.includes(prefs.interval)) state.interval = prefs.interval;
    if (typeof prefs.avgPrice === "boolean") state.showAvgPrice = prefs.avgPrice;
    if (prefs.indicators && typeof prefs.indicators === "object") {
      INDICATORS.forEach((ind) => {
        if (typeof prefs.indicators[ind.key] === "boolean") state.indicators[ind.key] = prefs.indicators[ind.key];
      });
    }
  } catch {
    /* modo privado pode bloquear o localStorage */
  }
}

function saveChartPrefs() {
  try {
    localStorage.setItem(CHART_STORAGE, JSON.stringify({
      height: state.chartHeight,
      interval: state.interval,
      avgPrice: state.showAvgPrice,
      indicators: state.indicators,
    }));
  } catch {
    /* modo privado pode bloquear o localStorage */
  }
}

function chartHeightBounds() {
  return { min: 260, max: Math.max(260, window.innerHeight - 120) };
}

function applyChartHeight() {
  const el = $("#asset-chart");
  if (!el || !state.chartHeight) return;
  const { min, max } = chartHeightBounds();
  el.style.height = `${Math.round(Math.max(min, Math.min(max, state.chartHeight)))}px`;
  chartInstance?.resize();
}

function setChartHeight(height, persist = false) {
  const { min, max } = chartHeightBounds();
  const next = Math.round(Math.max(min, Math.min(max, height)));
  state.chartHeight = next;
  const el = $("#asset-chart");
  if (el) el.style.height = `${next}px`;
  chartInstance?.resize();
  if (persist) saveChartPrefs();
}

// Alturas em % do container; sobram para o painel de preço o que os demais não usam.
// O volume fica sobreposto ao preço, como no TradingView, e não ocupa um painel próprio.
function chartGrids(panels) {
  const gap = 3;
  const subs = { macd: 12, rsi: 12, stoch: 12 };
  const used = panels.reduce((sum, p) => sum + (subs[p] || 0), 0);
  const price = 100 - 3 - 6 - used - gap * (panels.length - 1);
  const grids = [];
  let top = 3;
  for (const panel of panels) {
    const height = panel === "price" ? price : subs[panel];
    grids.push({ left: 8, right: 62, top: `${top}%`, height: `${height}%` });
    top += height + gap;
  }
  return grids;
}

function visiblePriceExtent() {
  const grid = chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
  const top = chartInstance.convertFromPixel({ yAxisIndex: 0 }, grid.y);
  const bottom = chartInstance.convertFromPixel({ yAxisIndex: 0 }, grid.y + grid.height);
  return [Math.min(top, bottom), Math.max(top, bottom)];
}

// Área do preço: arrastar move a janela vertical; arrastar o eixo escala.
function bindPriceScale(el, startPct, endPct) {
  const zr = chartInstance.getZr();
  let drag = null;
  zr.on("mousedown", (e) => {
    const grid = chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
    const inAxis = e.offsetX >= chartInstance.getWidth() - 62;
    const inPlot =
      e.offsetX >= grid.x &&
      e.offsetX <= grid.x + grid.width &&
      e.offsetY >= grid.y &&
      e.offsetY <= grid.y + grid.height;
    if (!inAxis && !inPlot) return;
    if (e.offsetY < grid.y - 4 || e.offsetY > grid.y + grid.height + 4) return;
    const extent = visiblePriceExtent();
    if (!(extent[1] > extent[0])) return;
    drag = {
      y: e.offsetY,
      min: extent[0],
      max: extent[1],
      h: grid.height,
      scale: inAxis,
    };
    el.classList.add(drag.scale ? "chart-scaling" : "chart-panning");
    zr.setCursorStyle(drag.scale ? "ns-resize" : "grabbing");
  });
  zr.on("mousemove", (e) => {
    if (!drag) return;
    const span = drag.max - drag.min;
    if (!span) return;
    if (drag.scale) {
      const factor = Math.exp((e.offsetY - drag.y) / 160);
      const center = (drag.min + drag.max) / 2;
      const next = span * factor;
      chartInstance.setOption(
        { yAxis: [{ min: center - next / 2, max: center + next / 2 }] },
      );
      return;
    }
    const shift = (span / Math.max(1, drag.h)) * (e.offsetY - drag.y);
    chartInstance.setOption({ yAxis: [{ min: drag.min + shift, max: drag.max + shift }] });
  });
  const stop = () => {
    if (!drag) return;
    drag = null;
    el.classList.remove("chart-scaling", "chart-panning");
    zr.setCursorStyle("default");
  };
  zr.on("mouseup", stop);
  zr.on("globalout", stop);
  zr.on("dblclick", () => {
    chartInstance.setOption({ yAxis: [{ min: null, max: null }] });
    chartInstance.dispatchAction({ type: "dataZoom", start: startPct, end: endPct });
  });
}

/* Candles e médias móveis (~1,2 MB) ficam fora do data.json e entram só na aba Ativos. */
let seriesLoading = null;

function loadSeries() {
  seriesLoading ??= fetch("series.json", { cache: "no-cache" })
    .then((resp) => {
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return resp.json();
    })
    .then((all) => {
      for (const [ticker, fields] of Object.entries(all)) {
        if (state.data.assets[ticker]) Object.assign(state.data.assets[ticker], fields);
      }
    })
    .catch((err) => {
      seriesLoading = null;
      throw err;
    });
  return seriesLoading;
}

const pad2 = (n) => String(n).padStart(2, "0");

function candleStamp(s) {
  return new Date(s.length === 10 ? s + "T00:00:00" : s.replace(" ", "T")).getTime();
}

function candleLabel(s, interval) {
  if (interval === "1h" || interval === "4h") {
    return s.slice(8, 10) + "/" + s.slice(5, 7) + " " + s.slice(11, 16);
  }
  if (interval === "1m") return s.slice(0, 4) + "/" + s.slice(5, 7);
  return s.slice(8, 10) + "/" + s.slice(5, 7);
}

function localStamp(ms, interval) {
  const d = new Date(ms);
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return interval === "1h" || interval === "4h" ? `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : day;
}

// Agrupa velas consecutivas com a mesma chave (semana, mês, bloco de 4 h) num candle só.
function groupCandles(candles, keyOf) {
  const out = [];
  let cur = null;
  let curKey = null;
  for (const row of candles) {
    const key = keyOf(row);
    if (key !== curKey) {
      if (cur) out.push(cur);
      cur = row.slice();
      curKey = key;
    } else {
      cur[2] = Math.max(cur[2], row[2]);
      cur[3] = Math.min(cur[3], row[3]);
      cur[4] = row[4];
      cur[5] += row[5];
    }
  }
  if (cur) out.push(cur);
  return out;
}

function weekKey(row) {
  const d = new Date(row[0] + "T00:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return localStamp(d.getTime(), "1d");
}

function intervalCandles(a, interval) {
  const intraday = a.candles_h;
  if (interval === "1h" || interval === "4h") {
    if (!intraday || !intraday.length) return a.candles;
    if (interval === "1h") return intraday;
    // B3 negocia 10h–17h; cripto segue o relógio cheio (blocos 0h, 4h, 8h...).
    const firstHour = a.class === "crypto" ? 0 : 10;
    return groupCandles(intraday, (r) => r[0].slice(0, 11) + Math.floor((Number(r[0].slice(11, 13)) - firstHour) / 4));
  }
  if (interval === "1w") return groupCandles(a.candles, weekKey);
  if (interval === "1m") return groupCandles(a.candles, (r) => r[0].slice(0, 7));
  return a.candles;
}

function renderAssetChart(a) {
  renderChartConfig();
  if (!window.echarts || !a.candles) {
    Promise.all([loadEcharts(), a.candles ? null : loadSeries()])
      .then(() => renderAssetChart(a))
      .catch(() => {});
    return;
  }
  const el = $("#asset-chart");
  chartInstance?.dispose();
  chartInstance = echarts.init(el);
  renderIndicatorToggles();

  const ind = state.indicators;
  // 1H/4H dependem dos candles intradiários, que nem todo ativo tem. Sem eles,
  // os botões ficam ocultos e o gráfico usa o diário.
  const intradayAvailable = Array.isArray(a.candles_h) && a.candles_h.length > 0;
  const interval =
    !intradayAvailable && (state.interval === "1h" || state.interval === "4h") ? "1d" : state.interval;
  const c = intervalCandles(a, interval);
  const closes = c.map((r) => r[4]);
  const dates = c.map((r) => r[0]);
  const ohlc = c.map((r) => [r[1], r[4], r[3], r[2]]);
  const last = c.length - 1;
  const lastClose = closes[last];
  const sc = a.scenarios;
  // Nem todo ativo tem cenário em todos os horizontes: só entram os que existem.
  const hs = state.data.horizons.filter((h) => sc?.[h]);
  // Os cenários são medidos em dias: os pontos futuros usam datas, não o passo do intervalo.
  const lastStamp = candleStamp(dates[last]);
  const future = hs.map((h) => localStamp(lastStamp + h * 86400000, "1d"));
  // Espaço vazio depois do último dado para poder arrastar o gráfico adiante,
  // mesmo sem candles futuros (o dataZoom normal para no fim das categorias).
  const stepMs = { "1h": 3600000, "4h": 14400000, "1d": 86400000, "1w": 604800000, "1m": 2592000000 }[interval];
  const blankCount = { "1h": 240, "4h": 240, "1d": 260, "1w": 104, "1m": 36 }[interval];
  const blankStart = lastStamp + (future.length ? hs[hs.length - 1] * 86400000 : 0);
  const blanks = [];
  for (let i = 1; i <= blankCount; i++) blanks.push(localStamp(blankStart + i * stepMs, interval));
  const x = [...dates, ...future, ...blanks];
  // Janela inicial legível: ~180 velas; o resto fica acessível arrastando.
  const visible = 180;
  const start = Math.max(0, last + 1 - visible);
  const startPct = x.length > 1 ? (start / (x.length - 1)) * 100 : 0;
  const endPct = x.length > 1 ? ((last + future.length) / (x.length - 1)) * 100 : 100;
  const pad = new Array(last).fill(null);
  const p10 = [...pad, lastClose, ...hs.map((h) => sc[h].p10_price)];
  const band = [...pad, 0, ...hs.map((h) => sc[h].p90_price - sc[h].p10_price)];
  const p50 = [...pad, lastClose, ...hs.map((h) => sc[h].p50_price)];

  // Preço médio da posição: só faz sentido se o ativo está na carteira e tem
  // custo registrado; em cripto o valor já está em USDT, igual ao gráfico.
  const position = state.data.portfolio?.positions.find((p) => p.ticker === a.ticker);
  const avgPrice = position && position.qty > 0 && position.avg_price > 0 ? position.avg_price : null;
  const showAvgPrice = avgPrice != null && state.showAvgPrice;
  chartAvgPrice = showAvgPrice ? avgPrice : null;

  const sma50 = ind.sma50 ? movingAverage(closes, 50) : null;
  const sma200 = ind.sma200 ? movingAverage(closes, 200) : null;
  const ema21 = ind.ema21 ? exponentialAverage(closes, 21) : null;
  const bb = ind.bb ? bollingerBands(closes) : null;
  const macd = ind.macd ? macdSeries(closes) : null;
  const rsi = ind.rsi ? relativeStrength(closes) : null;
  const stoch = ind.stoch ? stochasticSeries(c) : null;

  const panels = ["price", ...(ind.macd ? ["macd"] : []), ...(ind.rsi ? ["rsi"] : []), ...(ind.stoch ? ["stoch"] : [])];
  const gridOf = Object.fromEntries(panels.map((p, i) => [p, i]));
  const gridIndices = panels.map((_, i) => i);
  const lastGrid = panels.length - 1;

  const axisCommon = {
    axisLine: { lineStyle: { color: "rgba(255,255,255,.09)" } },
    axisTick: { show: false },
    axisLabel: { color: "#6b7484", fontSize: 10, fontFamily: "'SF Mono', ui-monospace, monospace" },
    splitLine: { lineStyle: { color: "rgba(255,255,255,.05)" } },
  };
  const lightLabel = { ...axisCommon.axisLabel, fontSize: 9 };

  // O eixo do volume é invisível e fica no mesmo grid do preço; o teto 4,2x
  // deixa as barras ocupando ~24% da altura, como o volume do TradingView.
  const yAxes = [
    { scale: true, gridIndex: 0, position: "right", ...axisCommon, axisLine: { show: false } },
    {
      min: 0, max: (e) => (Number.isFinite(e.max) && e.max > 0 ? e.max * 4.2 : 1),
      gridIndex: 0, position: "right", show: false,
    },
  ];
  const axisOf = { price: 0, volume: 1 };
  panels.slice(1).forEach((panel, idx) => {
    const gridIndex = idx + 1;
    axisOf[panel] = yAxes.length;
    if (panel === "macd") {
      yAxes.push({
        scale: true, gridIndex, position: "right", splitNumber: 2,
        ...axisCommon, axisLine: { show: false }, axisLabel: lightLabel,
      });
      return;
    }
    if (panel === "stoch") {
      // O %J pode passar de 0–100; o eixo acompanha para não cortar a linha.
      yAxes.push({
        min: (e) => (Number.isFinite(e.min) ? Math.min(0, Math.floor(e.min / 20) * 20) : 0),
        max: (e) => (Number.isFinite(e.max) ? Math.max(100, Math.ceil(e.max / 20) * 20) : 100),
        splitNumber: 4, gridIndex, position: "right",
        ...axisCommon, axisLine: { show: false }, axisLabel: lightLabel,
      });
      return;
    }
    yAxes.push({
      min: 0, max: 100, interval: 50, gridIndex, position: "right", splitNumber: 2,
      ...axisCommon, axisLine: { show: false }, axisLabel: lightLabel,
    });
  });

  const series = [
    {
      type: "candlestick",
      data: ohlc,
      xAxisIndex: 0,
      yAxisIndex: 0,
      itemStyle: {
        color: "#34d399", color0: "#f87171",
        borderColor: "#34d399", borderColor0: "#f87171",
      },
      markLine: !showAvgPrice ? undefined : {
        silent: true, symbol: "none", animation: false,
        lineStyle: { color: "rgba(251,191,36,.7)", type: "dashed", width: 1 },
        label: {
          // Etiqueta no gutter do eixo direito, como o "last price" do TradingView.
          // Sem moeda (o eixo já define a unidade) e sem centavos acima de 1000
          // para caber nos 62px reservados pelo grid.
          formatter: `PM ${nf(avgPrice, avgPrice >= 1000 ? 0 : 2)}`,
          position: "end", distance: 3,
          color: "#fbbf24", fontSize: 9,
          backgroundColor: "rgba(15,18,24,.95)", padding: [2, 4],
          borderColor: "rgba(251,191,36,.6)", borderWidth: 1, borderRadius: 3,
        },
        data: [{ yAxis: avgPrice }],
      },
    },
  ];

  if (ind.sma50) {
    series.push({
      name: "SMA50", type: "line", data: sma50, xAxisIndex: 0, yAxisIndex: 0,
      symbol: "none", smooth: false, lineStyle: { width: 1, color: "#7dd3fc", opacity: 0.75 }, silent: true,
    });
  }
  if (ind.sma200) {
    series.push({
      name: "SMA200", type: "line", data: sma200, xAxisIndex: 0, yAxisIndex: 0,
      symbol: "none", smooth: false, lineStyle: { width: 1, color: "#a78bfa", opacity: 0.7 }, silent: true,
    });
  }
  if (ind.ema21) {
    series.push({
      name: "EMA21", type: "line", data: ema21, xAxisIndex: 0, yAxisIndex: 0,
      symbol: "none", smooth: false, lineStyle: { width: 1, color: "#fbbf24", opacity: 0.8 }, silent: true,
    });
  }
  if (ind.bb) {
    series.push(
      {
        name: "BB base", type: "line", data: bb.lower, stack: "bb", xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { opacity: 0 }, silent: true,
      },
      {
        name: "BB faixa", type: "line", data: bb.band, stack: "bb", xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { opacity: 0 }, areaStyle: { color: "rgba(148,163,184,.10)" }, silent: true,
      },
      {
        name: "BB média", type: "line", data: bb.mid, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: "#94a3b8", opacity: 0.6 }, silent: true,
      },
    );
  }

  if (hs.length) {
    series.push(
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
        id: "p50",
        name: "P50", type: "line", data: p50, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: "#7dd3fc", opacity: 0.8 }, silent: true,
      },
    );
  }

  series.push({
    type: "bar", data: c.map((r) => r[5]), xAxisIndex: 0, yAxisIndex: axisOf.volume,
    barWidth: "55%", z: 1, silent: true,
    itemStyle: { color: (p) => (c[p.dataIndex][4] >= c[p.dataIndex][1] ? "rgba(52,211,153,.28)" : "rgba(248,113,113,.28)") },
  });

  if (ind.macd) {
    const gi = gridOf.macd;
    series.push(
      {
        type: "bar", data: macd.hist, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        itemStyle: { color: (p) => (p.value >= 0 ? "rgba(52,211,153,.55)" : "rgba(248,113,113,.55)") },
        silent: true,
      },
      {
        name: "MACD", type: "line", data: macd.dif, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        symbol: "none", lineStyle: { width: 1, color: "#7dd3fc" }, silent: true,
      },
      {
        name: "Sinal", type: "line", data: macd.dea, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        symbol: "none", lineStyle: { width: 1, color: "#fbbf24", opacity: 0.8 }, silent: true,
      },
    );
  }
  if (ind.rsi) {
    const gi = gridOf.rsi;
    series.push({
      name: "RSI", type: "line", data: rsi, xAxisIndex: gi, yAxisIndex: axisOf.rsi,
      symbol: "none", lineStyle: { width: 1, color: "#fbbf24" }, silent: true,
      markLine: {
        silent: true, symbol: "none", label: { show: false },
        lineStyle: { color: "rgba(255,255,255,.16)", type: "dashed" },
        data: [{ yAxis: 70 }, { yAxis: 30 }],
      },
    });
  }
  if (ind.stoch) {
    const gi = gridOf.stoch;
    series.push(
      {
        name: "%K", type: "line", data: stoch.k, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, color: "#f472b6" }, silent: true,
        markLine: {
          silent: true, symbol: "none", label: { show: false },
          lineStyle: { color: "rgba(255,255,255,.16)", type: "dashed" },
          data: [{ yAxis: 80 }, { yAxis: 20 }],
        },
      },
      {
        name: "%D", type: "line", data: stoch.d, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: "#7dd3fc", opacity: 0.8 }, silent: true,
      },
      {
        name: "%J", type: "line", data: stoch.j, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, type: "dotted", color: "#a78bfa" }, silent: true,
      },
    );
  }

  chartInstance.setOption({
    animation: false,
    backgroundColor: "transparent",
    grid: chartGrids(panels),
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: "#1a202b" } },
    tooltip: {
      trigger: "axis",
      backgroundColor: "rgba(15,18,24,.97)",
      borderColor: "rgba(255,255,255,.12)",
      padding: [9, 12],
      textStyle: { color: "#eef1f6", fontSize: 11.5, fontFamily: "-apple-system, 'SF Pro Text', sans-serif" },
      formatter: (params) => {
        if (!params.length) return "";
        const i = params[0].dataIndex;
        if (i > last) {
          const h = hs[i - last - 1];
          const s = h != null ? sc[h] : null;
          if (!s) return `<b>${x[i]}</b><br/><span style="color:#9aa4b5">sem dados</span>`;
          return `<b>Faixa em ${h} dias</b><br/>${future[i - last - 1]}<br/>
            P90 <b>${money(s.p90_price, a.currency)}</b><br/>
            P50 ${money(s.p50_price, a.currency)}<br/>
            P10 ${money(s.p10_price, a.currency)}<br/>
            <span style="color:#9aa4b5">${nf(s.prob_up, 0)}% de chance de alta</span>`;
        }
        const row = c[i];
        const extra = [];
        if (ind.sma50 && sma50[i] != null) extra.push(`SMA50 ${money(sma50[i], a.currency)}`);
        if (ind.sma200 && sma200[i] != null) extra.push(`SMA200 ${money(sma200[i], a.currency)}`);
        if (ind.ema21 && ema21[i] != null) extra.push(`EMA21 ${money(ema21[i], a.currency)}`);
        if (ind.bb && bb.mid[i] != null) extra.push(`BB ${money(bb.lower[i], a.currency)}–${money(bb.upper[i], a.currency)}`);
        if (ind.macd && macd.dif[i] != null) extra.push(`MACD ${nf(macd.dif[i], 3)} · sinal ${nf(macd.dea[i], 3)}`);
        if (ind.rsi && rsi[i] != null) extra.push(`RSI ${nf(rsi[i], 1)}`);
        if (ind.stoch && stoch.k[i] != null) extra.push(`Stoch %K ${nf(stoch.k[i], 1)} · %D ${nf(stoch.d[i], 1)} · %J ${nf(stoch.j[i], 1)}`);
        return `<b>${row[0]}</b><br/>
          abertura ${money(row[1], a.currency)} · fechamento <b>${money(row[4], a.currency)}</b><br/>
          máxima ${money(row[2], a.currency)} · mínima ${money(row[3], a.currency)} · vol ${nf(row[5], 0)}
          ${extra.length ? `<br/><span style="color:#9aa4b5">${extra.join(" · ")}</span>` : ""}`;
      },
    },
    xAxis: panels.map((_, i) => ({
      type: "category", data: x, boundaryGap: true, gridIndex: i, ...axisCommon,
      axisLabel: i === lastGrid
        ? {
            ...axisCommon.axisLabel,
            // Os pontos do leque são datas sem hora: rótulo dd/mm em qualquer intervalo.
            formatter: (v, idx) => (idx > last && v.length === 10 ? v.slice(8, 10) + "/" + v.slice(5, 7) : candleLabel(v, interval)),
          }
        : { show: false },
      splitLine: { show: false },
    })),
    yAxis: yAxes,
    dataZoom: [{ type: "inside", xAxisIndex: gridIndices, start: startPct, end: endPct }],
    series,
  });

  bindPriceScale(el, startPct, endPct);

  document.querySelectorAll("[data-interval]").forEach((b) => {
    const needsIntraday = b.dataset.interval === "1h" || b.dataset.interval === "4h";
    b.hidden = needsIntraday && !intradayAvailable;
    b.classList.toggle("active", b.dataset.interval === interval);
  });

  const symbol = a.class === "moeda"
    ? "FX_IDC:" + a.ticker
    : (a.class === "crypto" ? "BINANCE:" : "BMFBOVESPA:") + a.ticker;
  const tv = $("#tv-link");
  tv.href = "https://www.tradingview.com/chart/?symbol=" + encodeURIComponent(symbol);
  tv.title = `Abrir ${a.ticker} no TradingView`;
}

function resetChartView() {
  if (state.view === "ativos" && state.asset && state.data) {
    renderAssetChart(state.data.assets[state.asset]);
  }
}

function toggleChartExpand(force) {
  const panel = $("#asset-chart-panel");
  const button = $("#chart-expand");
  if (!panel) return;
  const on = force ?? !panel.classList.contains("expanded");
  panel.classList.toggle("expanded", on);
  document.body.classList.toggle("chart-expanded", on);
  button?.setAttribute("aria-pressed", String(on));
  if (state.view === "ativos" && state.asset && state.data) {
    renderAssetChart(state.data.assets[state.asset]);
  }
}


/* ---------- ativos: leitura qualitativa dos indicadores ---------- */

function readTag(label, tone) {
  return `<span class="read-tag read-${tone}"><i></i>${label}</span>`;
}

function volatilityRead(v, klass) {
  if (v == null) return ["—", "muted"];
  const [low, high] = klass === "crypto" ? [45, 70] : [30, 55];
  if (v < low) return ["Contida", "pos"];
  if (v > high) return ["Elevada", "warn"];
  return ["Normal", "muted"];
}

function atrRead(v, klass) {
  if (v == null) return ["—", "muted"];
  const [low, high] = klass === "crypto" ? [4, 7] : [2, 4];
  if (v < low) return ["Baixa", "pos"];
  if (v > high) return ["Alta", "warn"];
  return ["Média", "muted"];
}

function rsiRead(v) {
  if (v == null) return ["—", "muted"];
  if (v >= 65) return ["Aquecido", "warn"];
  if (v <= 35) return ["Pressionado", "neg"];
  return ["Neutro", "muted"];
}

function macdRead(v) {
  if (v == null) return ["—", "muted"];
  if (v > 0) return ["Alta", "pos"];
  if (v < 0) return ["Baixa", "neg"];
  return ["Plano", "muted"];
}

function returnRead(v, strong) {
  if (v == null) return ["—", "muted"];
  if (v >= strong) return ["Forte", "pos"];
  if (v > 0) return ["Positivo", "info"];
  if (v === 0) return ["Lateral", "muted"];
  if (v > -strong) return ["Negativo", "warn"];
  return ["Fraco", "neg"];
}

function highRead(dd) {
  if (dd == null) return ["—", "muted"];
  if (dd >= -3) return ["No topo", "pos"];
  if (dd >= -12) return ["Próximo", "info"];
  if (dd >= -25) return ["Correção", "warn"];
  return ["Longe", "neg"];
}

function lowRead(price, low) {
  if (!low) return ["—", "muted"];
  const up = (price / low - 1) * 100;
  if (up <= 3) return ["No fundo", "neg"];
  if (up <= 12) return ["Perto", "warn"];
  if (up <= 30) return ["Recuperando", "info"];
  return ["Distante", "muted"];
}

function renderAssetCards(a) {
  const m = a.metrics;
  const horizons = Object.keys(a.scenarios).map(Number);
  if (!horizons.includes(state.horizon)) {
    state.horizon = horizons.includes(30) ? 30 : horizons[0];
  }
  const horizon = state.horizon;
  const selectedScenario = a.scenarios[String(horizon)];
  const parts = a.score.parts.map((p) => {
    const ratio = p.points / p.max;
    const color = ratio >= 0.7 ? "#34d399" : ratio >= 0.4 ? "#7dd3fc" : "#f87171";
    return `<div class="score-part">
      <span>${p.name}</span>
      <span class="num ${p.points ? "" : "faint"}">${nf(p.points, 0)}<em>/${p.max}</em></span>
      <div class="bar"><i style="width:${ratio * 100}%;background:${p.points ? color : "transparent"}"></i></div>
      <span class="why">${p.why}</span>
    </div>`;
  }).join("");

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

  const reads = {
    vol30: volatilityRead(m.vol30, a.class),
    vol90: volatilityRead(m.vol90, a.class),
    atr: atrRead(m.atr_pct, a.class),
    rsi: rsiRead(m.rsi),
    macd: macdRead(m.macd_hist),
    ret30: returnRead(m.ret_30d, 8),
    ret365: returnRead(m.ret_365d, 20),
    high: highRead(m.dd_from_high),
    low: lowRead(m.price, m.low52),
  };

  const metricRows = [
    [`Vol 30d ${tip("Volatilidade anualizada dos últimos 30 dias.")}`, nf(m.vol30, 1) + "%", reads.vol30],
    [`Vol 90d ${tip("Volatilidade anualizada dos últimos 90 dias.")}`, nf(m.vol90, 1) + "%", reads.vol90],
    [`ATR ${tip("Average True Range: oscilação média diária em percentual do preço.")}`, nf(m.atr_pct, 2) + "%", reads.atr],
    [`RSI 14 ${tip("Força relativa de 0 a 100; acima de 70 é sobrecompra, abaixo de 30 sobrevenda.")}`, nf(m.rsi, 1), reads.rsi],
    [`MACD hist. ${tip("Histograma do MACD: positivo indica momento de alta, negativo de baixa.")}`, withSign(m.macd_hist, 3), reads.macd],
    [`30 dias ${tip("Retorno de preço no último mês.")}`, pctArrow(m.ret_30d), reads.ret30],
    [`12 meses ${tip("Retorno de preço nos últimos 12 meses.")}`, pctArrow(m.ret_365d), reads.ret365],
    [`Máx 52s ${tip("Maior preço das últimas 52 semanas. A leitura compara o preço atual com esse topo.")}`, money(m.high52, a.currency), reads.high],
    [`Mín 52s ${tip("Menor preço das últimas 52 semanas. A leitura compara o preço atual com esse fundo.")}`, money(m.low52, a.currency), reads.low],
  ].map(([k, v, [label, tone]]) => `<dt>${k}</dt><dd>${v}</dd><dd class="ind-read">${readTag(label, tone)}</dd>`).join("");

  const an = a.fundamental_analysis;
  const analysis = an ? `
        <div class="analysis-block">
          <p class="analysis-verdict ${an.tone}">${an.headline}</p>
          <ul class="analysis">${an.bullets.map((b) => `<li class="${b.tone}">${b.text}</li>`).join("")}</ul>
        </div>` : "";

  const src = a.fundamentals ? (state.data.source === "mock" ? "simulado" : "fundamentus") : "sem dados";

  $("#asset-cards").innerHTML = `
    <div class="asset-grid">
      <div class="panel">
        <div class="panel-title"><h2>Score</h2><span class="hint">0 a 100</span></div>
        <div class="score-total">
          <div class="score-total-row">
            <b>${nf(a.score.total, 0)}<em>/100</em></b>
            <span class="score-badge ${scoreBand(a.score.total)}">${a.score.label}</span>
          </div>
          <div class="bar"><i style="width:${a.score.total}%;background:${ringColor(a.score.total)}"></i></div>
        </div>
        <div class="score-parts">${parts}</div>
      </div>
      <div class="panel">
        <div class="panel-title"><h2>Indicadores</h2><span class="hint">tendência e momento</span></div>
        <div class="ind-head">
          <span>Indicador</span><span>Valor</span>
          <span>Leitura ${tip("Leitura qualitativa de cada indicador: verde favorável, âmbar atenção, vermelho desfavorável.")}</span>
        </div>
        <dl class="kv kv-ind">${metricRows}</dl>
      </div>
      <div class="panel">
        <div class="panel-title"><h2>Fundamentos</h2><span class="hint">${src}</span></div>
        <dl class="kv">${fundRows}</dl>${analysis}
      </div>
    </div>
    <div class="panel" style="margin-top:16px">
      <div class="panel-title">
        <h2>Faixas de preço por horizonte</h2>
        <span class="hint">preço mediano · faixa P10–P90 · clique em um prazo para ver o detalhe ${tip("Repete os retornos históricos do ativo. P10 é o resultado pessimista, P90 o otimista; P50 é a mediana. O prazo selecionado também é marcado no gráfico acima.")}</span>
      </div>
      <div class="scenario-grid">${scenarioCards(a.scenarios, (s) => money(s.p50_price, a.currency), { selectable: true, selected: horizon })}</div>
      <p class="scenario-detail" id="scenario-detail">${selectedScenario ? scenarioSummary(horizon, selectedScenario, a) : ""}</p>
    </div>`;
}

function renderAsset(d) {
  const a = d.assets[state.asset];
  if (!a) return;
  renderChips(d);
  renderAssetHead(a);
  renderAssetChart(a);
  renderAssetCards(a);
  const wanted = assetHref(state.asset);
  if (location.hash !== wanted) history.replaceState(null, "", wanted);
}

/* ---------- scanner ---------- */

function renderScannerToolbar(d) {
  const { klass, trend, minScore } = state.filter;
  const classOpts = [["all", "Todos"], ["acao", "Ações"], ["etf", "ETFs"], ["crypto", "Cripto"], ["moeda", "Moedas"]];
  const trendOpts = [["all", "Todas"], ["Alta", "Alta"], ["Lateral", "Lateral"], ["Baixa", "Baixa"]];
  const scoreOpts = [[0, "Todos"], [70, "≥ 70"], [55, "≥ 55"], [40, "≥ 40"]];
  $("#scanner-toolbar").innerHTML = `
    <div class="search-wrap">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>
      </svg>
      <input class="search" id="scan-q" placeholder="Buscar ticker ou nome" aria-label="Buscar ativo" value="${state.filter.q}">
    </div>
    <div class="seg" role="group" aria-label="Classe do ativo">
      ${classOpts.map(([v, label]) => `
        <button class="${klass === v ? "active" : ""}" data-class="${v}">${label}</button>`).join("")}
    </div>
    <label class="tool-filter">Tendência
      <select id="scan-trend" class="tool-select">
        ${trendOpts.map(([v, label]) => `<option value="${v}" ${trend === v ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </label>
    <label class="tool-filter">Score
      <select id="scan-score" class="tool-select">
        ${scoreOpts.map(([v, label]) => `<option value="${v}" ${minScore === v ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </label>
    <label class="toggle" style="margin-left:auto">
      <input type="checkbox" id="scan-200" ${state.filter.above200 ? "checked" : ""}>
      acima da SMA200
    </label>`;
}

function scannerRows(d) {
  const { q, klass, above200, trend, minScore } = state.filter;
  let rows = d.scan.filter((s) => {
    if (klass !== "all" && s.class !== klass) return false;
    if (above200 && !s.above_sma200) return false;
    if (trend !== "all" && s.trend !== trend) return false;
    if (minScore && s.score < minScore) return false;
    if (q && !(s.ticker + " " + s.name).toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });
  const { key, dir } = state.sort;
  rows.sort((a, b) => {
    const va = a[key], vb = b[key];
    if (typeof va === "string" || typeof vb === "string") {
      return String(va ?? "").localeCompare(String(vb ?? "")) * dir;
    }
    return ((va ?? -Infinity) - (vb ?? -Infinity)) * dir;
  });

  scanCount = rows.length;
  if (!rows.length) return `<tr><td colspan="12" class="empty">Nenhum ativo com esses filtros.</td></tr>`;

  return rows.map((s) => `
    <tr ${d.assets[s.ticker] ? `class="clickable" data-asset="${s.ticker}"` : ""}>
      <td class="td-ticker">${tickerCell(s.ticker, s.name, s.class, d)}</td>
      <td class="num td-price">${money(s.price, s.currency)}</td>
      ${SCAN_RETURNS.map(([k]) => `<td class="num td-ret">${pctArrow(s[k])}</td>`).join("")}
      <td class="num td-scan-spark hide-sm" title="60 dias">
        <canvas class="spark" data-spark-scan="${s.ticker}"></canvas>
      </td>
      <td class="td-trend"><span class="tag ${s.trend.toLowerCase()}">${s.trend}</span></td>
      <td class="num td-rsi">${nf(s.rsi, 0)}</td>
      <td class="num td-dy hide-sm">${s.dy != null ? nf(s.dy, 1) + "%" : "—"}</td>
      <td class="num td-pl hide-sm">${s.pl != null ? nf(s.pl, 1) : "—"}</td>
      <td class="num td-score"><span class="score-badge ${scoreBand(s.score)}">${nf(s.score, 0)}</span></td>
      <td class="chev-col">${d.assets[s.ticker] ? '<span class="chev">›</span>' : ""}</td>
    </tr>`).join("");
}

function renderScanner(d) {
  renderScannerToolbar(d);
  const cols = [
    ["ticker", "Ativo", ""],
    ["price", "Preço", "num"],
    ...SCAN_RETURNS.map(([key, label]) => [key, label, "num"]),
    ["spark", "60d", "num hide-sm"],
    ["trend", "Tendência", ""],
    ["rsi", "RSI", "num"],
    ["dy", "DY", "num hide-sm"],
    ["pl", "P/L", "num hide-sm"],
    ["score", "Score", "num"],
  ];
  const colTips = {
    spark: tip("Mini gráfico dos últimos 60 dias."),
    rsi: tip("Força relativa de 0 a 100."),
    dy: tip("Dividend yield dos últimos 12 meses."),
    pl: tip("Preço sobre lucro; menor costuma indicar desconto."),
    score: tip("Score de 0 a 100 por tendência, momento, valor e qualidade."),
  };
  const head = cols.map(([key, label, klass]) => {
    if (key === "spark") return `<th class="${klass}">${label}${colTips[key] || ""}</th>`;
    const sortMark = state.sort.key === key ? `<span class="arrow">${state.sort.dir > 0 ? "↑" : "↓"}</span>` : "";
    return `<th class="sortable ${klass}" data-sort="${key}">${label}${colTips[key] || ""}${sortMark}</th>`;
  });
  head.push("<th class='chev-col'></th>");

  const total = d.scan.length;
  const above = d.scan.filter((s) => s.above_sma200).length;
  const up = d.scan.filter((s) => s.day_change > 0).length;
  const best = d.scan.reduce((a, b) => (b.score > a.score ? b : a), d.scan[0]);

  $("#scanner-summary").innerHTML = `
    <div class="scan-stat"><span>Monitorados</span><b>${total}</b></div>
    <div class="scan-stat"><span>Acima da SMA200</span><b>${above}</b><small>${nf((above / total) * 100, 0)}% do total</small></div>
    <div class="scan-stat"><span>Em alta hoje</span><b class="pos">${up}</b><small>${nf((up / total) * 100, 0)}% do total</small></div>
    <div class="scan-stat"><span>Maior score</span><b>${best ? nf(best.score, 0) : "—"}</b><small>${best ? best.ticker : ""}</small></div>`;

  const rows = scannerRows(d);
  const sortLabel = cols.find(([k]) => k === state.sort.key)?.[1] || state.sort.key;

  $("#scanner-table").innerHTML = `
    <div class="panel-title">
      <h2>Triagem</h2>
      <span class="hint">${scanCount} de ${total} ativos · ${sortLabel} ${state.sort.dir > 0 ? "↑" : "↓"}</span>
    </div>
    ${table(head, [rows])}
    <p class="footnote">
      Score combina tendência (40), momento (25), valor/desconto (20) e qualidade (15).
      Triagem quantitativa, não recomendação.
    </p>`;

  const sparks = new Map(d.scan.map((s) => [s.ticker, s.spark]));
  $("#scanner-table").querySelectorAll("[data-spark-scan]").forEach((canvas) => {
    drawSpark(canvas, sparks.get(canvas.dataset.sparkScan));
  });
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
  const earn = b.assets.filter((a) => a.earn);
  const earnTotal = earn.reduce((sum, a) => sum + a.value_usdt, 0);
  const ptax = d.meta.ptax;
  const priced = b.assets.filter((a) => a.value_usdt > 0).sort((x, y) => y.value_usdt - x.value_usdt);
  const topN = priced.slice(0, 4);
  const restValue = priced.slice(4).reduce((sum, a) => sum + a.value_usdt, 0);
  const comp = [
    ...topN.map((a) => ({ name: a.asset, value: a.value_usdt })),
    ...(restValue > 0 ? [{ name: "Outros", value: restValue }] : []),
  ];
  const topShare = priced[0] ? (priced[0].value_usdt / b.total_usdt) * 100 : 0;
  const binancePalette = ["#f0b90b", "#7dd3fc", "#34d399", "#a78bfa", "#94a3b8"];

  summary.innerHTML = `
    <div class="panel-title" style="grid-column:1/-1">
      <h2>Conta Binance</h2>
      <span class="hint">spot + earn · somente leitura · lida em ${when}</span>
    </div>
    <div class="acc-main">
      <div class="label">Total na Binance ${tip("Soma das posições spot e Simple Earn, convertida em USDT.")}</div>
      <div class="acc-value">US$ ${nf(b.total_usdt)}</div>
      <div class="acc-sub">
        ≈ ${brl(b.total_usdt * ptax)}
        <span class="faint">· dólar PTAX ${nf(ptax, 3)}</span>
        <span class="faint">·</span>
        <span class="${signCls(b.day_pnl_usdt)}">${arrow(b.day_pnl_usdt)} ${signedUsd(b.day_pnl_usdt)} hoje</span>
      </div>
      <div class="acc-stats">
        <div class="acc-stat">
          <span>Valorização</span>
          <b class="${signCls(b.pnl_usdt)}">${b.pnl_usdt == null ? "—" : signedUsd(b.pnl_usdt)}</b>
          <small>${b.pnl_pct == null ? "sem custo estimado" : `${pct(b.pnl_pct)} desde o custo`}</small>
        </div>
        <div class="acc-stat">
          <span>Custo estimado</span>
          <b>${b.cost_usdt == null ? "—" : "US$ " + nf(b.cost_usdt)}</b>
          <small>histórico de trades</small>
        </div>
        <div class="acc-stat">
          <span>Em Earn</span>
          <b>US$ ${nf(earnTotal)}</b>
          <small>${earn.length} ${earn.length === 1 ? "ativo" : "ativos"}</small>
        </div>
      </div>
    </div>
    <div class="acc-side">
      <div class="donut-wrap">
        <div id="binance-chart" class="breakdown-chart"></div>
        <div class="donut-center"><span>${priced[0] ? priced[0].asset : "Total"}</span><b>${nf(topShare, 0)}%</b></div>
      </div>
      <div class="breakdown-legend">
        ${comp.map((c, i) => `<span class="legend-item"><i style="background:${binancePalette[i]}"></i>${c.name} <b>${nf((c.value / b.total_usdt) * 100, 1)}%</b></span>`).join("")}
      </div>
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
    "<th class='chev-col'></th>",
  ];
  const list = state.binance.hideDust
    ? b.assets.filter((a) => a.value_usdt >= 0.01)
    : b.assets;
  const hidden = b.assets.length - list.length;
  const rows = list.length
    ? list.map((a, i) => {
      const pair = d.assets[a.asset + "USDT"] ? a.asset + "USDT" : null;
      return `
      <tr ${pair ? `class="clickable" data-asset="${pair}" title="Abrir ${pair}"` : ""}>
        <td class="b-asset">
          <div class="ticker-cell">
            ${logo(a.asset, d)}
            <div class="ticker-text">
              <span class="ticker">${a.asset}${a.earn ? ' <span class="tag earn">Earn</span>' : ""}</span>
              <span class="asset-name">${a.earn ? "Simple Earn" : "Spot"}</span>
            </div>
          </div>
        </td>
        <td class="num b-qty hide-sm">${qtyFmt(a.qty)}</td>
        <td class="num b-price">US$ ${priceFmt(a.price_usdt)}</td>
        <td class="num b-avg hide-sm dim">${a.avg_price_usdt ? "US$ " + priceFmt(a.avg_price_usdt) : "—"}</td>
        <td class="num b-spark hide-sm">
          ${a.spark && a.spark.length
            ? `<div style="display:flex;align-items:center;gap:8px;justify-content:flex-end">
                 <canvas class="spark" data-spark-binance="${i}" title="60d ${pct(a.ret_60d)}"></canvas>
                 <span class="asset-name ${signCls(a.ret_60d)}">${arrow(a.ret_60d)} ${pct(a.ret_60d)}</span>
               </div>`
            : `<span class="faint">—</span>`}
        </td>
        <td class="num b-pnl">
          ${a.pnl_usdt == null
            ? `<span class="dim">—</span>`
            : `${usdArrow(a.pnl_usdt)}
               <span class="asset-name ${signCls(a.pnl_pct)}">${pct(a.pnl_pct)}</span>`}
        </td>
        <td class="num b-weight hide-sm dim">
          <span class="weight"><span class="track"><i style="width:${a.weight}%"></i></span>${nf(a.weight, 1)}%</span>
        </td>
        <td class="num b-value">US$ ${nf(a.value_usdt)}</td>
        <td class="chev-col">${pair ? '<span class="chev">›</span>' : ""}</td>
      </tr>`}).join("")
    : `<tr><td colspan="9" class="empty">Nenhuma posição acima do filtro.</td></tr>`;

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
    ${unpriced}
    <details class="methodology">
      <summary>Como os valores são calculados</summary>
      <p>
        Saldos spot e Simple Earn (LD*) lidos da API da Binance, em dólar (USDT). Preço médio e
        valorização são estimados pelo histórico de trades (myTrades, até 1.000 por par);
        depósitos, P2P e transferências não entram no custo. Aba independente da Carteira
        (aba Dados), não entra no cálculo de risco.
      </p>
    </details>`;

  binanceChart?.dispose();
  binanceChart = null;
  if (comp.length) {
    if (!window.echarts) {
      loadEcharts().then(() => renderBinance(d)).catch(() => {});
      return;
    }
    binanceChart = echarts.init($("#binance-chart"));
    binanceChart.setOption({
      animation: false,
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        backgroundColor: "rgba(15,18,24,.97)",
        borderColor: "rgba(255,255,255,.12)",
        padding: [8, 11],
        textStyle: { color: "#eef1f6", fontSize: 11.5, fontFamily: "-apple-system, 'SF Pro Text', sans-serif" },
        formatter: (p) => `<b>${p.name}</b><br/>US$ ${nf(p.value)} · ${nf(p.percent, 1)}%`,
      },
      series: [{
        type: "pie",
        radius: ["58%", "90%"],
        center: ["50%", "50%"],
        startAngle: 90,
        itemStyle: { borderColor: "#0f1218", borderWidth: 2 },
        label: { show: false },
        emphasis: { scaleSize: 5 },
        data: comp.map((c, i) => ({
          name: c.name,
          value: c.value,
          itemStyle: { color: binancePalette[i] },
        })),
      }],
    });
  }

  holdings.querySelectorAll("[data-spark-binance]").forEach((canvas) => {
    const a = list[Number(canvas.dataset.sparkBinance)];
    if (a) drawSpark(canvas, a.spark);
  });
}

/* ---------- dados ---------- */

function localRows() {
  try {
    const raw = localStorage.getItem(POS_STORAGE);
    const rows = raw ? JSON.parse(raw) : null;
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

function saveLocalRows(rows) {
  try {
    localStorage.setItem(POS_STORAGE, JSON.stringify(rows));
  } catch {
    /* modo privado pode bloquear o localStorage; a tabela segue em memória */
  }
}

async function fetchPortfolio() {
  const resp = await fetch("/api/portfolio", { cache: "no-store" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function postPortfolio(body) {
  const resp = await fetch("/api/portfolio", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(out.error || `HTTP ${resp.status}`);
  return out;
}

function dataRowsHtml() {
  const s = state.dados;
  if (!s.available) {
    return `<tr><td colspan="6" class="empty">Editor indisponível. Rode <code>uv run stonks serve</code> para editar a carteira.</td></tr>`;
  }
  if (!s.rows.length) {
    return `<tr><td colspan="6" class="empty">Nenhuma posição. Use “Adicionar”.</td></tr>`;
  }
  return s.rows.map((row, i) => `
    <tr>
      <td><input class="cell cell-ticker" data-row="${i}" data-field="ticker" value="${esc(row.ticker)}"
        placeholder="PETR4" aria-label="Ticker da linha ${i + 1}" spellcheck="false" autocomplete="off"></td>
      <td><select class="cell" data-row="${i}" data-field="class" aria-label="Classe da linha ${i + 1}">
        ${POS_CLASSES.map((k) => `<option value="${k}" ${row.class === k ? "selected" : ""}>${CLASS_LABEL[k]}</option>`).join("")}
      </select></td>
      <td><input class="cell num" type="number" step="any" min="0" inputmode="decimal"
        data-row="${i}" data-field="qty" value="${esc(row.qty)}" aria-label="Quantidade da linha ${i + 1}"></td>
      <td><input class="cell num" type="number" step="any" min="0" inputmode="decimal"
        data-row="${i}" data-field="avg_price" value="${esc(row.avg_price)}" aria-label="Preço médio da linha ${i + 1}"></td>
      <td><select class="cell" data-row="${i}" data-field="currency" aria-label="Moeda da linha ${i + 1}">
        ${POS_CURRENCIES.map((k) => `<option value="${k}" ${row.currency === k ? "selected" : ""}>${k}</option>`).join("")}
      </select></td>
      <td class="data-actions"><button class="icon-btn" data-row-remove="${i}" aria-label="Remover linha ${i + 1}" title="Remover">✕</button></td>
    </tr>`).join("");
}

function updateDataStatus() {
  const el = $("#data-status");
  if (!el) return;
  const s = state.dados;
  if (!s.available) {
    el.className = "hint neg";
    el.textContent = s.error || "editor offline";
    return;
  }
  if (s.error) {
    el.className = "hint neg";
    el.textContent = s.error;
    return;
  }
  if (s.busy) {
    el.className = "hint";
    el.textContent = "recalculando…";
    return;
  }
  const count = `${s.rows.length} ${s.rows.length === 1 ? "posição" : "posições"}`;
  const stateMsg = s.dirty
    ? "alterações não salvas"
    : s.local ? "salvo neste navegador" : "usando a carteira de exemplo";
  el.className = "hint" + (s.message ? " pos" : "");
  el.textContent = s.message || count + " · " + stateMsg;
}

function renderData() {
  const s = state.dados;
  const canSave = s.available && !s.busy;

  $("#data-editor").innerHTML = `
    <div class="panel-title">
      <h2>Posições da carteira</h2>
      <div class="data-buttons">
        <span class="hint" id="data-status"></span>
        <button class="btn" data-row-add ${s.available ? "" : "disabled"}>Adicionar</button>
        <button class="btn primary" data-data-save ${canSave ? "" : "disabled"}>
          ${s.busy ? "Recalculando…" : "Salvar"}
        </button>
      </div>
    </div>
    <div class="data-scroll">
      <table class="data-table">
        <thead><tr>
          <th>Ativo</th>
          <th>Classe</th>
          <th class="num">Quantidade</th>
          <th class="num">Preço médio</th>
          <th>Moeda</th>
          <th></th>
        </tr></thead>
        <tbody>${dataRowsHtml()}</tbody>
      </table>
    </div>`;
  updateDataStatus();
}

function sameRows(a, b) {
  if (a.length !== b.length) return false;
  return a.every((row, i) => {
    const other = b[i];
    return row.ticker === other.ticker
      && row.class === other.class
      && row.currency === other.currency
      && Number(row.qty) === Number(other.qty)
      && Number(row.avg_price) === Number(other.avg_price);
  });
}

async function initData() {
  const s = state.dados;
  const refresh = () => { if (state.view === "dados") renderData(); };
  let out;
  try {
    out = await fetchPortfolio();
  } catch (err) {
    s.available = false;
    s.error = "Editor indisponível: " + err.message;
    s.rows = [];
    refresh();
    return;
  }
  s.available = true;
  s.rows = out.rows;
  const stored = localRows();
  if (!stored) {
    refresh();
    return;
  }
  // Iguais às do servidor: o data.json já reflete essas posições, não há o que recalcular.
  if (sameRows(stored, out.rows)) {
    s.local = true;
    refresh();
    return;
  }
  try {
    const res = await postPortfolio({ rows: stored });
    s.rows = res.rows;
    s.local = true;
    if (s.dirty) refresh();
    else applyPayload(res.payload);
  } catch {
    s.message = "carteira salva no navegador inválida — usando a carteira de exemplo";
    refresh();
  }
}

async function saveData() {
  const s = state.dados;
  if (s.busy || !s.available) return;
  s.busy = true;
  s.error = "";
  s.message = "";
  renderData();
  try {
    const res = await postPortfolio({ rows: s.rows });
    s.rows = res.rows;
    s.dirty = false;
    s.local = true;
    saveLocalRows(res.rows);
    s.message = "aplicado e salvo neste navegador";
    applyPayload(res.payload);
  } catch (err) {
    s.error = err.message;
  } finally {
    s.busy = false;
    renderData();
  }
}

function addDataRow() {
  const s = state.dados;
  s.rows.push({ ticker: "", class: "acao", qty: "", avg_price: "", currency: "BRL" });
  s.dirty = true;
  s.error = "";
  s.message = "";
  renderData();
  const inputs = document.querySelectorAll('#data-editor [data-field="ticker"]');
  inputs[inputs.length - 1]?.focus();
}

function removeDataRow(index) {
  const s = state.dados;
  s.rows.splice(index, 1);
  s.dirty = true;
  s.error = "";
  s.message = "";
  renderData();
}

function updateDataCell(target) {
  const s = state.dados;
  const row = s.rows[Number(target.dataset.row)];
  if (!row || !target.dataset.field) return;
  row[target.dataset.field] = target.value;
  s.dirty = true;
  s.error = "";
  s.message = "";
  updateDataStatus();
}

/* ---------- navegação ---------- */

function assetHref(ticker) {
  return "#ativos/" + encodeURIComponent(ticker);
}

function parseRoute() {
  const [view, rawAsset] = location.hash.replace(/^#/, "").split("/");
  let asset = null;
  if (rawAsset) {
    try {
      asset = decodeURIComponent(rawAsset);
    } catch {
      asset = null;
    }
  }
  return { view: VIEWS.includes(view) ? view : "home", asset };
}

function openInNewTab(ticker) {
  window.open(assetHref(ticker), "_blank", "noopener");
}

function openNewTabIfModified(ev, ticker) {
  if (!ev.metaKey && !ev.ctrlKey) return false;
  ev.preventDefault();
  openInNewTab(ticker);
  return true;
}

function setView(view) {
  state.view = view;
  if (view !== "ativos" && document.body.classList.contains("chart-expanded")) toggleChartExpand(false);
  document.body.dataset.currentView = view;
  document.querySelectorAll(".tabs button").forEach((b) => {
    const on = b.dataset.view === view;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  if (view === "home") document.querySelector(".tabs button").tabIndex = 0;
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  if (!renderedViews.has(view)) renderView(view);
  const wanted = view === "home" ? "" : view === "ativos" ? assetHref(state.asset) : "#" + view;
  if (location.hash !== wanted) {
    const url = view === "home" ? location.pathname + location.search : wanted;
    history.replaceState(null, "", url);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  requestAnimationFrame(() => {
    chartInstance?.resize();
    breakdownChart?.resize();
    binanceChart?.resize();
  });
}

function openAsset(ticker) {
  if (!state.data.assets[ticker]) return;
  state.asset = ticker;
  if (state.view === "ativos") {
    renderAsset(state.data);
  } else {
    // A aba Ativos depende do ativo selecionado: invalida o cache de renderização
    // para que setView mostre o par clicado, e não o ativo visitado antes.
    renderedViews.delete("ativos");
    setView("ativos");
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function bindEvents() {
  document.addEventListener("click", (ev) => {
    if (state.combo.open && !ev.target.closest("#asset-picker")) closeCombo();
    if (!ev.target.closest(".chart-config-wrap")) closeChartConfig();

    const comboOpt = ev.target.closest("[data-combo-option]");
    if (comboOpt) {
      if (openNewTabIfModified(ev, comboOpt.dataset.comboOption)) return;
      return chooseCombo(comboOpt.dataset.comboOption);
    }

    const brand = ev.target.closest(".brand");
    if (brand) {
      ev.preventDefault();
      return setView("home");
    }

    const tab = ev.target.closest(".tabs [data-view], .landing-cta[data-view]");
    if (tab) return setView(tab.dataset.view);

    const chip = ev.target.closest("[data-chip]");
    if (chip) {
      if (openNewTabIfModified(ev, chip.dataset.chip)) return;
      state.asset = chip.dataset.chip;
      return renderAsset(state.data);
    }

    const assetRow = ev.target.closest("[data-asset]");
    if (assetRow) {
      if (openNewTabIfModified(ev, assetRow.dataset.asset)) return;
      return openAsset(assetRow.dataset.asset);
    }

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

    if (ev.target.closest("[data-row-add]")) return addDataRow();

    const rowRemove = ev.target.closest("[data-row-remove]");
    if (rowRemove) return removeDataRow(Number(rowRemove.dataset.rowRemove));

    if (ev.target.closest("[data-data-save]")) return saveData();

    const breakdown = ev.target.closest("[data-breakdown]");
    if (breakdown) {
      state.breakdown = breakdown.dataset.breakdown;
      return renderBreakdownChart(state.data);
    }

    const intervalBtn = ev.target.closest("[data-interval]");
    if (intervalBtn) {
      state.interval = intervalBtn.dataset.interval;
      saveChartPrefs();
      return renderAssetChart(state.data.assets[state.asset]);
    }

    const horizonBtn = ev.target.closest("[data-horizon]");
    if (horizonBtn) return selectHorizon(Number(horizonBtn.dataset.horizon));

    const indicator = ev.target.closest("[data-indicator]");
    if (indicator) {
      const key = indicator.dataset.indicator;
      state.indicators[key] = !state.indicators[key];
      saveChartPrefs();
      return renderAssetChart(state.data.assets[state.asset]);
    }

    if (ev.target.closest("#chart-reset")) return resetChartView();
    if (ev.target.closest("#chart-expand")) return toggleChartExpand();
    if (ev.target.closest("#chart-config")) return toggleChartConfig();
  });

  // Clique direito sobre a linha do preço médio oculta a linha; para reexibir,
  // use a engrenagem ao lado do botão de expandir.
  const chartEl = $("#asset-chart");
  chartEl?.addEventListener("contextmenu", (ev) => {
    if (!chartInstance || chartAvgPrice == null) return;
    const y = chartInstance.convertToPixel({ yAxisIndex: 0 }, chartAvgPrice);
    const offset = ev.clientY - chartEl.getBoundingClientRect().top;
    if (!Number.isFinite(y) || Math.abs(offset - y) > 8) return;
    ev.preventDefault();
    setAvgPriceVisible(false);
  });

  // No macOS, Ctrl+clique abre o menu de contexto em vez de disparar click.
  document.addEventListener("contextmenu", (ev) => {
    if (!ev.ctrlKey) return;
    const target = ev.target.closest("[data-asset], [data-chip], [data-combo-option]");
    if (!target) return;
    ev.preventDefault();
    openInNewTab(target.dataset.asset || target.dataset.chip || target.dataset.comboOption);
  });

  document.addEventListener("focusin", (ev) => {
    if (ev.target.id === "asset-search" && !state.combo.open) openCombo();
  });

  document.addEventListener("input", (ev) => {
    const cell = ev.target.closest("#data-editor [data-field]");
    if (cell) return updateDataCell(cell);
    if (ev.target.id === "asset-search") {
      if (!state.combo.open) openCombo();
      return filterCombo(ev.target.value);
    }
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
    const cell = ev.target.closest("#data-editor [data-field]");
    if (cell) return updateDataCell(cell);
    if (ev.target.id === "cfg-avg-price") return setAvgPriceVisible(ev.target.checked);
    if (ev.target.id === "scan-200") {
      state.filter.above200 = ev.target.checked;
      renderScanner(state.data);
    }
    if (ev.target.id === "scan-trend") {
      state.filter.trend = ev.target.value;
      renderScanner(state.data);
    }
    if (ev.target.id === "scan-score") {
      state.filter.minScore = Number(ev.target.value);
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
    binanceChart?.resize();
  });

  let chartDrag = null;
  document.addEventListener("pointerdown", (ev) => {
    if (!ev.target.closest("#chart-resizer")) return;
    const el = $("#asset-chart");
    chartDrag = { y: ev.clientY, height: el.getBoundingClientRect().height };
    document.body.classList.add("resizing-chart");
    ev.preventDefault();
  });
  document.addEventListener("pointermove", (ev) => {
    if (!chartDrag) return;
    setChartHeight(chartDrag.height + ev.clientY - chartDrag.y);
  });
  const endChartDrag = () => {
    if (!chartDrag) return;
    chartDrag = null;
    document.body.classList.remove("resizing-chart");
    saveChartPrefs();
  };
  document.addEventListener("pointerup", endChartDrag);
  document.addEventListener("pointercancel", endChartDrag);

  window.addEventListener("hashchange", () => {
    const { view, asset } = parseRoute();
    if (asset && state.data.assets[asset]) state.asset = asset;
    if (view === "ativos" && asset) {
      if (state.view === "ativos") return renderAsset(state.data);
      renderedViews.delete("ativos");
    }
    if (view !== state.view || view === "home" || asset) setView(view);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.target.id === "asset-search") {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        return moveCombo(1);
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        return moveCombo(-1);
      }
      if (ev.key === "Enter") {
        ev.preventDefault();
        return chooseCombo(comboOptions()[state.combo.active]?.dataset.comboOption);
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        return closeCombo();
      }
      if (ev.key === "Tab") return closeCombo();
    }
    if (ev.key === "Escape" && !$("#chart-config-menu")?.hidden) {
      ev.preventDefault();
      return closeChartConfig();
    }
    if (ev.key === "Escape" && document.body.classList.contains("chart-expanded")) {
      ev.preventDefault();
      return toggleChartExpand(false);
    }
    if (ev.target.id === "chart-resizer" && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
      ev.preventDefault();
      const el = $("#asset-chart");
      const height = el.getBoundingClientRect().height + (ev.key === "ArrowDown" ? 40 : -40);
      setChartHeight(height, true);
      return;
    }
    if (ev.target.matches("input, textarea")) return;
    const tab = ev.target.closest('[role="tab"]');
    if (tab) {
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      const i = tabs.indexOf(tab);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[ev.key];
      if (next != null) {
        ev.preventDefault();
        const target = tabs[(next + tabs.length) % tabs.length];
        target.focus();
        return setView(target.dataset.view);
      }
    }
    const map = { 1: "carteira", 2: "binance", 3: "ativos", 4: "scanner", 5: "dados" };
    if (map[ev.key]) setView(map[ev.key]);
  });
}

/* ---------- boot ---------- */

function renderView(view) {
  const d = state.data;
  if (!d) return;
  renderedViews.add(view);
  if (view === "home") renderHome(d);
  else if (view === "carteira") {
    renderHero(d);
    renderPositions(d);
    renderPortScenarios(d);
    renderPortfolioDetail(d);
  } else if (view === "binance") renderBinance(d);
  else if (view === "ativos") renderAsset(d);
  else if (view === "scanner") renderScanner(d);
  else if (view === "dados") renderData();
}

function renderShell(d) {
  if (!d.assets[state.asset]) state.asset = Object.keys(d.assets)[0];
  renderMeta(d);
  renderView(state.view);
}

function applyPayload(d) {
  state.data = d;
  renderedViews.clear();
  renderShell(d);
}

async function init() {
  try {
    const resp = await fetch("data.json", { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.data = await resp.json();
    state.asset = Object.keys(state.data.assets)[0];
    loadChartPrefs();
    applyChartHeight();
    renderMeta(state.data);
    bindEvents();

    const { view, asset } = parseRoute();
    if (asset && state.data.assets[asset]) state.asset = asset;
    setView(view);
    document.body.classList.add("ready");
    // A carteira salva no navegador pode exigir um recálculo no servidor: não
    // bloqueia a primeira pintura, atualiza o painel quando terminar.
    initData();
  } catch (err) {
    document.body.classList.add("ready");
    $("#hero").innerHTML = `<div class="empty-state">
      <b>Não foi possível carregar os dados</b>
      <p>Rode <code>uv run stonks build</code> e recarregue a página.</p>
      <p class="faint">${err.message}</p>
    </div>`;
  }
}

init();
