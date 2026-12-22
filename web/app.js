/* Stonks — painel local. Sem framework: estado + render + ECharts. */

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = (v, d = 2) =>
  Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = (v) => "R$ " + nf(v);
// Eixo e crosshair: no máximo 2 casas (4 abaixo de 0,10) e sem zeros à direita.
const axisNum = (v) =>
  Number(v).toLocaleString("pt-BR", { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 0.1 ? 2 : 4 });

const CLASS_LABEL = { acao: "Ação", etf: "ETF", fii: "FII", crypto: "Cripto", moeda: "Moeda", cash: "Caixa" };
const FNG_LABEL = {
  "Extreme Fear": "medo extremo",
  Fear: "medo",
  Neutral: "neutro",
  Greed: "ganância",
  "Extreme Greed": "ganância extrema",
};
// Intervalos dos candles. 1H/4H vêm dos candles intradiários; 1D usa o diário
// e 1W/1M agregam o diário no navegador.
const INTERVALS = ["1h", "4h", "1d", "1w", "1m"];
// Colunas de retorno do scanner.
const SCAN_RETURNS = [
  ["day_change", "1D"],
  ["ret_7d", "7D"],
  ["ret_30d", "30D"],
];
const VIEWS = ["home", "carteira", "binance", "ativos", "scanner", "ir", "ia", "dados"];
const POS_CLASSES = ["acao", "etf", "fii", "crypto", "cash"];
const POS_CURRENCIES = ["BRL", "USDT"];
const POS_STORAGE = "stonks.portfolio.v1";
const PROFILE_STORAGE = "stonks.profile.v1";
const LLM_STORAGE = "stonks.llm.v1";
const PROFILES = [["conservador", "Conservador"], ["moderado", "Moderado"], ["agressivo", "Agressivo"]];
const THEME_STORAGE = "stonks.theme.v1";
// O padrão é o escuro atual; os demais temas vivem em [data-theme] no theme.css.
const THEMES = [
  { key: "dark", label: "Escuro", meta: "#08090c", swatch: "#7dd3fc" },
  { key: "light", label: "Claro", meta: "#f5f6f8", swatch: "#f1f3f6" },
  { key: "matrix", label: "Matrix", meta: "#000000", swatch: "#00ff9c" },
  { key: "claude", label: "Claude", meta: "#1f1e1d", swatch: "#d97757" },
  { key: "tokyo", label: "Tokyo Night", meta: "#1a1b26", swatch: "#7aa2f7" },
];

/* ---------- tema ---------- */

/* Cores dos gráficos saem dos tokens do tema; trocar de tema redesenha os gráficos. */
function cssVar(name, fallback = "") {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function chartColors() {
  return {
    text: cssVar("--text", "#eef1f6"),
    muted: cssVar("--muted", "#9aa4b5"),
    faint: cssVar("--faint", "#6b7484"),
    accent: cssVar("--accent", "#7dd3fc"),
    accentRgb: cssVar("--accent-rgb", "125, 211, 252"),
    pos: cssVar("--pos", "#34d399"),
    neg: cssVar("--neg", "#f87171"),
    posRgb: cssVar("--pos-rgb", "52, 211, 153"),
    negRgb: cssVar("--neg-rgb", "248, 113, 113"),
    warn: cssVar("--warn", "#fbbf24"),
    violet: cssVar("--violet", "#a78bfa"),
    tint: cssVar("--tint", "255, 255, 255"),
    surface: cssVar("--surface", "#0f1218"),
    surface3: cssVar("--surface-3", "#1a202b"),
    tooltip: cssVar("--tooltip-bg", "rgba(20, 25, 34, 0.97)"),
    border: cssVar("--line-strong", "rgba(255, 255, 255, 0.13)"),
    // Indicadores técnicos têm tons próprios no tema claro.
    ind: (key) => cssVar(`--ind-${key}`),
  };
}

/* Cor do indicador: o tema pode sobrescrever e, sem override, vale a cor de fábrica. */
const indColor = (key, fallback) => cssVar(`--ind-${key}`, fallback);

const chartPalette = () => {
  const c = chartColors();
  return [c.accent, c.pos, c.warn, c.violet, c.neg, c.muted];
};

function localTheme() {
  try {
    const value = localStorage.getItem(THEME_STORAGE);
    return THEMES.some((t) => t.key === value) ? value : null;
  } catch {
    return null;
  }
}

function saveLocalTheme(theme) {
  try {
    localStorage.setItem(THEME_STORAGE, theme);
  } catch {
    /* sem localStorage o tema vale só para esta sessão */
  }
}

function currentTheme() {
  const key = document.documentElement.dataset.theme;
  return THEMES.some((t) => t.key === key) ? key : "dark";
}

/* `rerender` fica falso no boot: o tema já veio do script inline do index.html. */
function applyTheme(theme, rerender = true) {
  const entry = THEMES.find((t) => t.key === theme) || THEMES[0];
  document.documentElement.dataset.theme = entry.key;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", entry.meta);
  if (rerender && state.data) renderView(state.view);
}
const ACTION_META = {
  comprar: { label: "Comprar", cls: "pos" },
  manter: { label: "Manter", cls: "neutral" },
  reduzir: { label: "Reduzir", cls: "warn" },
  vender: { label: "Vender", cls: "neg" },
  esperar: { label: "Esperar", cls: "neutral" },
};
const CHART_STORAGE = "stonks.chart.v1";
const HLINE_STORAGE = "stonks.hlines.v1";
// Divisor do zoom vertical e do horizontal: maior = menos sensível.
const SCALE_SENSITIVITY_MIN = 160;
const SCALE_SENSITIVITY_MAX = 960;
const HISTORY_STORAGE = "stonks.history.v1";
// Aportes e retiradas ficam fora da variação do patrimônio (valor com sinal).
const FLOWS_STORAGE = "stonks.flows.v1";
const IR_TYPES_STORAGE = "stonks.ir.tipos.v1";
const IR_LOSSES_STORAGE = "stonks.ir.prejuizos.v1";
const TRADES_STORAGE = "stonks.negociacoes.v1";
const IR_MAX_BYTES = 8_000_000;
const IR_TYPES = [
  ["acao", "Ação"],
  ["unit", "Unit"],
  ["etf", "ETF"],
  ["etf_rf", "ETF de renda fixa"],
  ["bdr", "BDR"],
  ["fii", "FII"],
];
// Classe da carteira (aba Dados) a partir do tipo fiscal do IR.
const IR_CLASS = {
  acao: "acao", unit: "acao", etf: "etf", etf_rf: "etf", bdr: "acao", fii: "fii",
};

const state = {
  data: null,
  view: "home",
  asset: null,
  breakdown: "classe",
  binance: { hideDust: true },
  sort: { key: "score", dir: -1 },
  filter: { q: "", klass: "all", above200: false, trend: "all", minScore: 0 },
  combo: { open: false, active: 0, query: "" },
  ia: { ticker: null, open: false, active: 0, query: "" },
  interval: "1d",
  horizon: 30,
  chartHeight: null,
  showAvgPrice: true,
  showLegend: false,
  scaleSensitivity: 40,
  indicatorsOpen: true,
  indicators: {
    volume: true,
    sma20: false, sma50: true, sma200: true,
    ema9: false, ema21: true, ema50: false, ema200: false,
    vwap: false, supertrend: false, psar: false,
    bb: false, macd: false, rsi: false, stoch: false, atr: false,
  },
  dados: {
    rows: [],
    profile: "moderado",
    llm: false,
    llm_available: false,
    llm_model: "",
    available: true,
    busy: false,
    dirty: false,
    local: false,
    message: "",
    error: "",
  },
  ir: {
    report: null,
    busy: false,
    error: "",
    available: true,
    mode: null,
    filename: "",
    payload: "",
    types: {},
    losses: { common: 0, day: 0, fii: 0 },
    openAsset: null,
    openMonth: null,
  },
};

let chartInstance = null;
let chartAvgPrice = null;
// Chave do enquadramento atual (ticker + intervalo) e memória do zoom por chave,
// para trocar indicador/altura sem voltar o gráfico para a janela inicial.
let chartZoomKey = null;
const chartZoomMemory = new Map();
// Régua do Shift + arrastar: o controller evita empilhar listeners a cada render.
let chartMeasureAbort = null;
let chartClearMeasure = null;
// Linhas horizontais (Ctrl + H): arrastáveis e salvas por ativo no navegador.
let chartHLinesAbort = null;
let chartAddHLine = null;
let chartPointerY = null;
let breakdownChart = null;
let historyChart = null;
// Painel de aportes/retiradas fica aberto entre renders (troca de tema, recálculo).
let historyFlowsOpen = false;
let binanceChart = null;
let iaChart = null;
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
const ringColor = (v) => (v >= 70 ? cssVar("--pos") : v < 40 ? cssVar("--neg") : cssVar("--accent"));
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
      <span class="ticker-line">
        <span class="ticker">${ticker}</span>
      </span>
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
  const tc = chartColors();

  ctx.beginPath();
  values.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.strokeStyle = up ? tc.pos : tc.neg;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  ctx.lineTo(x(values.length - 1), h);
  ctx.lineTo(x(0), h);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, up ? `rgba(${tc.posRgb},.20)` : `rgba(${tc.negRgb},.20)`);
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
  badge.hidden = d.source !== "live";
  badge.textContent = "ao vivo";
  badge.className = "badge live";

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
}

/* ---------- homepage ---------- */

function renderHome(d) {
  const p = d.portfolio;
  const t = p.totals;
  const stats = $("#home-stats");

  if (stats) {
    stats.innerHTML = `
      <div class="home-stat"><span>Patrimônio</span><b>${brl(t.value_brl)}</b></div>
      <div class="home-stat"><span>Resultado</span><b class="${signCls(t.pnl_brl)}">${signedBrl(t.pnl_brl)} <em class="${signCls(t.pnl_pct)}">${pct(t.pnl_pct)}</em></b></div>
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
  const palette = chartPalette();

  preview.innerHTML = `
    <div class="pv-head">
      <div>
        <span class="pv-label">Patrimônio</span>
        <b class="pv-value">${brl(t.value_brl)}</b>
      </div>
      <span class="pv-pill ${signCls(t.pnl_brl)}">${arrow(t.pnl_brl)} ${signedBrl(t.pnl_brl)} <em>${pct(t.pnl_pct)}</em></span>
    </div>
    <div class="pv-alloc">
      <div class="pv-alloc-head"><span>Alocação</span><span>por classe</span></div>
      <div class="pv-stack">${alloc.map((a, i) => `
        <i style="width:${Math.max(2, a.weight)}%;background:${palette[i % palette.length]}"></i>
      `).join("")}</div>
      <div class="pv-legend">${alloc.map((a, i) => `
        <span><i style="background:${palette[i % palette.length]}"></i>${esc(a.label)} <b>${nf(a.weight, 1)}%</b></span>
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
    </div>`;

  d.portfolio.positions.forEach((p) => {
    const canvas = document.querySelector(`[data-spark="${p.ticker}"]`);
    if (canvas) drawSpark(canvas, p.spark);
  });
}

/* ---------- histórico do patrimônio ---------- */

function historySeries() {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_STORAGE) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function recordHistory(d) {
  const value = d?.portfolio?.totals?.value_brl;
  if (!(value > 0)) return;
  const series = historySeries();
  const today = new Date().toISOString().slice(0, 10);
  const last = series[series.length - 1];
  // Um ponto por dia: reabrir o painel no mesmo dia atualiza o valor de hoje.
  if (last?.date === today) last.value = value;
  else series.push({ date: today, value });
  if (series.length > 900) series.splice(0, series.length - 900);
  try {
    localStorage.setItem(HISTORY_STORAGE, JSON.stringify(series));
  } catch {
    // Sem localStorage o gráfico fica só com o ponto do dia; o resto do painel funciona.
  }
}

/* Variações por janela contra o último registro até N dias atrás; sem registro na
   janela, o período não aparece. Aportes e retiradas do intervalo saem da conta:
   dinheiro que entra ou sai não é ganho nem perda. */
function historyChanges(series, flows) {
  const dayMs = 86_400_000;
  const time = (p) => Date.parse(`${p.date}T00:00:00Z`);
  const last = series[series.length - 1];
  const change = (ref) => {
    const flow = flows.reduce(
      (sum, f) => (f.date > ref.date && f.date <= last.date ? sum + f.amount : sum), 0);
    const delta = last.value - ref.value - flow;
    return {
      delta,
      pct: ref.value > 0 ? (delta / ref.value) * 100 : null,
      flow,
      refDate: ref.date,
    };
  };
  const rows = [];
  for (const [days, label] of [[1, "1 dia"], [7, "7 dias"], [30, "30 dias"], [90, "90 dias"], [365, "1 ano"]]) {
    const target = time(last) - days * dayMs;
    let ref = null;
    for (let i = series.length - 2; i >= 0; i--) {
      if (time(series[i]) <= target) { ref = series[i]; break; }
    }
    if (ref) rows.push({ label, ...change(ref) });
  }
  const first = series[0];
  if (!rows.some((r) => r.refDate === first.date)) rows.push({ label: "Desde o início", ...change(first) });
  return rows;
}

function historyFlows() {
  try {
    const stored = JSON.parse(localStorage.getItem(FLOWS_STORAGE) || "[]");
    if (!Array.isArray(stored)) return [];
    return stored
      .map((f) => ({ id: String(f?.id ?? ""), date: String(f?.date ?? ""), amount: Number(f?.amount) }))
      .filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.date) && Number.isFinite(f.amount) && f.amount !== 0)
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

function saveHistoryFlows(flows) {
  try {
    localStorage.setItem(FLOWS_STORAGE, JSON.stringify(flows));
  } catch {
    /* sem localStorage os lançamentos não persistem */
  }
}

function historyStats(series, flows) {
  return historyChanges(series, flows).map((r) => {
    const ref = r.refDate.split("-").reverse().join("/");
    const movement = r.flow < 0
      ? ` Retirada de ${brl(Math.abs(r.flow))} no período não entra na variação.`
      : r.flow > 0
        ? ` Aporte de ${brl(r.flow)} no período não entra na variação.`
        : "";
    const help = `Variação do patrimônio em relação a ${ref}.${movement}`;
    const value = `${signedBrl(r.delta)}${r.pct === null ? "" : `<span class="dim"> ${pct(r.pct)}</span>`}`;
    return statTile(r.label, value, signCls(r.delta), help);
  }).join("");
}

function historyFlowsHtml(flows) {
  const today = new Date().toISOString().slice(0, 10);
  const rows = flows.slice().reverse().map((f) => `
    <div class="flow-row">
      <span class="flow-date">${f.date.split("-").reverse().join("/")}</span>
      <span class="flow-kind ${signCls(f.amount)}">${f.amount > 0 ? "Aporte" : "Retirada"}</span>
      <b class="${signCls(f.amount)}">${signedBrl(f.amount)}</b>
      <button class="icon-btn" data-flow-remove="${esc(f.id)}" aria-label="Remover lançamento" title="Remover">✕</button>
    </div>`).join("");
  return `
    <div class="history-flows" ${historyFlowsOpen ? "" : "hidden"}>
      <form class="flow-form" data-flow-form>
        <input class="cell" type="date" name="date" value="${today}" max="${today}" aria-label="Data do lançamento">
        <select class="cell" name="kind" aria-label="Tipo de lançamento">
          <option value="retirada">Retirada</option>
          <option value="aporte">Aporte</option>
        </select>
        <input class="cell num" type="number" name="amount" step="0.01" min="0.01" required inputmode="decimal" placeholder="Valor" aria-label="Valor em reais">
        <button class="btn primary" type="submit">Lançar</button>
      </form>
      ${rows ? `<div class="flow-list">${rows}</div>` : ""}
      <p class="hint">A linha do gráfico mostra o patrimônio real; aportes e retiradas ficam fora da variação.</p>
    </div>`;
}

function bindHistoryFlows(el) {
  el.querySelector("[data-flows-toggle]")?.addEventListener("click", () => {
    historyFlowsOpen = !historyFlowsOpen;
    renderPortfolioHistory();
  });
  el.querySelector("[data-flow-form]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const amount = Number(form.amount.value);
    if (!form.date.value || !(amount > 0)) return;
    const flows = historyFlows();
    flows.push({
      id: `${form.date.value}-${Date.now().toString(36)}`,
      date: form.date.value,
      amount: form.kind.value === "aporte" ? amount : -amount,
    });
    saveHistoryFlows(flows.sort((a, b) => a.date.localeCompare(b.date)));
    historyFlowsOpen = true;
    renderPortfolioHistory();
  });
  el.querySelectorAll("[data-flow-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      saveHistoryFlows(historyFlows().filter((f) => f.id !== btn.dataset.flowRemove));
      renderPortfolioHistory();
    });
  });
}

function renderPortfolioHistory() {
  const el = $("#portfolio-history");
  if (!el || !state.data) return;
  const series = historySeries();
  const flows = historyFlows();
  const title = `
    <div class="panel-title">
      <h2>Evolução do patrimônio ${tip("Um ponto por dia, salvo neste navegador a cada abertura do painel. Aportes e retiradas não contam como variação.")}</h2>
      <button class="btn flow-toggle" data-flows-toggle aria-expanded="${historyFlowsOpen}">
        Aportes e retiradas${flows.length ? ` · ${flows.length}` : ""}
      </button>
    </div>`;
  if (series.length < 2) {
    el.innerHTML = `${title}<p class="hint">O histórico começa hoje: o gráfico aparece a partir do segundo dia de uso.</p>${historyFlowsHtml(flows)}`;
    bindHistoryFlows(el);
    return;
  }
  el.innerHTML = `${title}<div id="history-chart" class="history-chart"></div>`
    + `<div class="history-stats">${historyStats(series, flows)}</div>${historyFlowsHtml(flows)}`;
  bindHistoryFlows(el);

  const draw = () => {
    const tc = chartColors();
    const values = series.map((p) => p.value);
    const span = Math.max(...values) - Math.min(...values);
    // Sempre em milhares ("R$ 25,4k"); faixas muito estreitas pedem duas casas.
    const yLabel = (v) => {
      if (v < 1000) return "R$ " + nf(v, 0);
      return "R$ " + nf(v / 1000, span < 1000 ? 2 : 1) + "k";
    };
    historyChart?.dispose();
    historyChart = echarts.init($("#history-chart"));
    historyChart.setOption({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 8, right: 12, top: 12, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        backgroundColor: tc.tooltip,
        borderColor: tc.border,
        padding: [8, 11],
        textStyle: { color: tc.text, fontSize: 11.5, fontFamily: "inherit" },
        formatter: (points) => {
          const p = points[0];
          const point = series[p.dataIndex];
          const day = point.date.split("-").reverse().join("/");
          const dayFlows = flows
            .filter((f) => f.date === point.date)
            .map((f) => `${f.amount > 0 ? "Aporte" : "Retirada"} ${brl(Math.abs(f.amount))}`)
            .join("<br/>");
          const note = dayFlows ? `<br/><span style="color:${tc.muted}">${dayFlows}</span>` : "";
          return `<b>${day}</b><br/>${brl(p.value)}${note}`;
        },
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: series.map((p) => p.date.slice(8, 10) + "/" + p.date.slice(5, 7)),
        axisLine: { lineStyle: { color: `rgba(${tc.tint},.12)` } },
        axisTick: { show: false },
        axisLabel: { color: tc.muted, fontSize: 10.5 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: `rgba(${tc.tint},.06)` } },
        axisLabel: {
          color: tc.muted,
          fontSize: 10.5,
          formatter: yLabel,
        },
      },
      series: [{
        type: "line",
        data: series.map((p) => p.value),
        smooth: true,
        symbol: "none",
        lineStyle: { color: tc.accent, width: 2 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: `rgba(${tc.accentRgb},.22)` },
            { offset: 1, color: `rgba(${tc.accentRgb},0)` },
          ]),
        },
      }],
    });
  };

  if (window.echarts) draw();
  else loadEcharts().then(draw).catch(() => {});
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
    : d.portfolio.breakdown.map((b) => ({ label: b.label, name: b.label, cls: b.class, value: b.value, weight: b.weight }));

  const tc = chartColors();
  const palette = chartPalette();
  const colorOf = (it, i) =>
    (!detail && it.cls && cssVar(`--class-${it.cls}`)) || palette[i % palette.length];
  breakdownChart?.dispose();
  breakdownChart = echarts.init($("#breakdown-chart"));

  breakdownChart.setOption({
    animation: false,
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      backgroundColor: tc.tooltip,
      borderColor: tc.border,
      padding: [8, 11],
      textStyle: { color: tc.text, fontSize: 11.5, fontFamily: "inherit" },
      formatter: (p) => `<b>${p.name}</b><br/>${brl(p.value)} · ${nf(p.percent, 1)}%`,
    },
    series: [{
      type: "pie",
      radius: ["56%", "88%"],
      center: ["50%", "50%"],
      startAngle: 90,
      itemStyle: { borderColor: tc.surface, borderWidth: 2 },
      label: { show: false },
      emphasis: { scaleSize: 5 },
      data: items.map((it, i) => ({
        name: it.label,
        value: it.value,
        itemStyle: { color: colorOf(it, i) },
      })),
    }],
  });

  $("#breakdown-legend").innerHTML = items.map((it, i) => `
    <span class="legend-item">
      <i style="background:${colorOf(it, i)}"></i>${it.label}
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
  const hhi = r.hhi ?? 0;
  const top = d.portfolio.positions[0];

  $("#portfolio-detail").innerHTML = `
    <div class="panel-title">
      <h2>Diversificação</h2>
      <span class="hint">composição, concentração e exposição com os pesos atuais ${tip("Calculado sobre as posições da carteira. Não inclui a aba Binance.")}</span>
    </div>
    <div class="diversify-body">
      <div class="risk-grid">
        <div class="risk-stat">
          <span>Concentração ${tip("Índice HHI (Herfindahl-Hirschman): soma dos quadrados dos pesos. Quanto mais perto de 1, mais concentrada a carteira.")}</span>
          <b>${nf(hhi, 3)}</b>
          <small>${r.concentration || "—"}</small>
          <div class="hhi-scale"><i style="left:${Math.min(hhi * 100, 100)}%"></i></div>
        </div>
        <div class="risk-stat"><span>Maior posição</span><b>${top ? `${top.ticker} · ${nf(top.weight, 1)}%` : "—"}</b><small>${top ? top.name : "sem posições"}</small></div>
        <div class="risk-stat"><span>Ativos em dólar</span><b>${nf(e.usd_linked, 1)}%</b><small>cripto e exposição internacional</small></div>
        <div class="risk-stat">
          <span>Ativos efetivos ${tip("Inverso do HHI: quantas posições de peso igual teriam a mesma dispersão da carteira. Quanto mais perto do número de posições, mais diversificada.")}</span>
          <b>${hhi ? nf(1 / hhi, 1) : "—"}</b>
          <small>${d.portfolio.positions.length} posições na carteira</small>
        </div>
      </div>
      <div class="diversify-comp">
        <div class="comp-head">
          <span class="comp-label">Composição ${tip("Peso de cada classe ou de cada posição no patrimônio.")}</span>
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
      </div>
    </div>`;

  renderBreakdownChart(d);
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
  { key: "volume", label: "Volume", color: "#64748b" },
  { key: "sma20", label: "SMA 20", color: "#38bdf8" },
  { key: "sma50", label: "SMA 50", color: "#7dd3fc" },
  { key: "sma200", label: "SMA 200", color: "#a78bfa" },
  { key: "ema9", label: "EMA 9", color: "#22d3ee" },
  { key: "ema21", label: "EMA 21", color: "#fbbf24" },
  { key: "ema50", label: "EMA 50", color: "#c084fc" },
  { key: "ema200", label: "EMA 200", color: "#e879f9" },
  { key: "vwap", label: "VWAP 20", color: "#facc15" },
  { key: "supertrend", label: "Supertrend", color: "#34d399" },
  { key: "psar", label: "Parabolic SAR", color: "#f472b6" },
  { key: "bb", label: "Bollinger", color: "#94a3b8" },
  { key: "macd", label: "MACD", color: "#34d399", panel: true },
  { key: "rsi", label: "RSI", color: "#fbbf24", panel: true },
  { key: "stoch", label: "Stoch 14 3", color: "#f472b6", panel: true },
  { key: "atr", label: "ATR", color: "#fca5a5", panel: true },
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

// ATR de Wilder: média do true range, suavizada como o RSI.
function averageTrueRange(candles, n = 14) {
  const tr = candles.map((r, i) => {
    if (i === 0) return r[2] - r[3];
    const prevClose = candles[i - 1][4];
    return Math.max(r[2] - r[3], Math.abs(r[2] - prevClose), Math.abs(r[3] - prevClose));
  });
  const out = new Array(candles.length).fill(null);
  let atr = null;
  for (let i = 0; i < tr.length; i++) {
    if (i === n - 1) {
      atr = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
      out[i] = atr;
    } else if (i >= n) {
      atr = (atr * (n - 1) + tr[i]) / n;
      out[i] = atr;
    }
  }
  return out;
}

// VWAP de janela curta: preço típico ponderado pelo volume dos últimos n candles.
function vwapSeries(candles, n = 20) {
  const out = new Array(candles.length).fill(null);
  for (let i = n - 1; i < candles.length; i++) {
    let pv = 0;
    let vol = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const [, , high, low, close, volume] = candles[j];
      pv += ((high + low + close) / 3) * volume;
      vol += volume;
    }
    out[i] = vol > 0 ? pv / vol : null;
  }
  return out;
}

// Supertrend: faixas de ATR que viram suporte ou resistência conforme a tendência.
function supertrendSeries(candles, period = 10, mult = 3) {
  const atr = averageTrueRange(candles, period);
  const up = new Array(candles.length).fill(null);
  const down = new Array(candles.length).fill(null);
  let prevUpper = null;
  let prevLower = null;
  let dir = 1;
  for (let i = 0; i < candles.length; i++) {
    if (atr[i] == null) continue;
    const [high, low, close] = [candles[i][2], candles[i][3], candles[i][4]];
    const mid = (high + low) / 2;
    const basicUpper = mid + mult * atr[i];
    const basicLower = mid - mult * atr[i];
    let finalUpper = basicUpper;
    let finalLower = basicLower;
    if (prevUpper != null) {
      const prevClose = candles[i - 1][4];
      finalUpper = basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper;
      finalLower = basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower;
    }
    if (prevUpper == null) dir = close >= mid ? 1 : -1;
    else if (dir === 1) dir = close < finalLower ? -1 : 1;
    else dir = close > finalUpper ? 1 : -1;
    if (dir === 1) up[i] = finalLower;
    else down[i] = finalUpper;
    prevUpper = finalUpper;
    prevLower = finalLower;
  }
  return { up, down };
}

// Parabolic SAR: pontos que acompanham a tendência e aceleram até a reversão.
function parabolicSarSeries(candles, step = 0.02, max = 0.2) {
  const out = new Array(candles.length).fill(null);
  if (!candles.length) return out;
  let up = true;
  let af = step;
  let extreme = candles[0][2];
  let sar = candles[0][3];
  out[0] = sar;
  for (let i = 1; i < candles.length; i++) {
    const high = candles[i][2];
    const low = candles[i][3];
    sar += af * (extreme - sar);
    if (up) {
      if (low < sar) {
        up = false;
        sar = extreme;
        extreme = low;
        af = step;
      } else if (high > extreme) {
        extreme = high;
        af = Math.min(af + step, max);
      }
    } else if (high > sar) {
      up = true;
      sar = extreme;
      extreme = high;
      af = step;
    } else if (low < extreme) {
      extreme = low;
      af = Math.min(af + step, max);
    }
    out[i] = sar;
  }
  return out;
}

function renderIndicatorToggles() {
  const host = $("#indicator-toggles");
  if (!host) return;
  host.innerHTML = INDICATORS.map((ind) => {
    const on = Boolean(state.indicators[ind.key]);
    return `<button type="button" class="ind-toggle${on ? " active" : ""}" data-indicator="${ind.key}"
      aria-pressed="${on}" title="${on ? "Ocultar" : "Mostrar"} ${ind.label}">
      <i style="background:${indColor(ind.key, ind.color)}"></i>${ind.label}</button>`;
  }).join("");
}

function scaleDivisor() {
  const raw = Number.isFinite(state.scaleSensitivity) ? state.scaleSensitivity : 40;
  const level = Math.max(0, Math.min(100, raw));
  return SCALE_SENSITIVITY_MAX - level * ((SCALE_SENSITIVITY_MAX - SCALE_SENSITIVITY_MIN) / 100);
}

function scaleSensitivityLabel() {
  const divisor = scaleDivisor();
  if (divisor >= 560) return "Baixa";
  if (divisor >= 320) return "Média";
  return "Alta";
}

function renderChartConfig() {
  const avg = $("#cfg-avg-price");
  if (avg) avg.checked = state.showAvgPrice;
  const legend = $("#cfg-chart-legend");
  if (legend) legend.checked = state.showLegend;
  const scale = $("#cfg-scale-sensitivity");
  if (scale) scale.value = state.scaleSensitivity;
  const scaleValue = $("#cfg-scale-value");
  if (scaleValue) scaleValue.textContent = scaleSensitivityLabel();
}

function rerenderChart() {
  if (state.data?.assets[state.asset]) renderAssetChart(state.data.assets[state.asset]);
}

function setAvgPriceVisible(on) {
  state.showAvgPrice = on;
  saveChartPrefs();
  renderChartConfig();
  rerenderChart();
}

function setLegendVisible(on) {
  state.showLegend = on;
  saveChartPrefs();
  renderChartConfig();
  rerenderChart();
}

function setScaleSensitivity(value, persist = true) {
  const next = Math.max(0, Math.min(100, Number(value)));
  if (!Number.isFinite(next)) return;
  state.scaleSensitivity = next;
  if (persist) saveChartPrefs();
  renderChartConfig();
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

/* O menu de indicadores aberto/fechado é preferência global, não do ativo. */
function applyIndicatorsOpen(open) {
  state.indicatorsOpen = open;
  const row = $("#chart-indicators-row");
  const btn = $("#chart-indicators");
  if (!row || !btn) return;
  row.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
}

function toggleChartIndicators(force) {
  const row = $("#chart-indicators-row");
  if (!row) return;
  applyIndicatorsOpen(force ?? row.hidden);
  saveChartPrefs();
}

/* Preferências do gráfico valem para todos os ativos e ficam no navegador. */
function loadChartPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem(CHART_STORAGE) || "null");
    if (!prefs || typeof prefs !== "object") return;
    if (Number.isFinite(prefs.height)) state.chartHeight = Math.round(prefs.height);
    if (INTERVALS.includes(prefs.interval)) state.interval = prefs.interval;
    if (typeof prefs.avgPrice === "boolean") state.showAvgPrice = prefs.avgPrice;
    if (typeof prefs.legend === "boolean") state.showLegend = prefs.legend;
    if (Number.isFinite(prefs.scaleSensitivity)) {
      state.scaleSensitivity = Math.max(0, Math.min(100, prefs.scaleSensitivity));
    }
    if (typeof prefs.indicatorsOpen === "boolean") state.indicatorsOpen = prefs.indicatorsOpen;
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
      legend: state.showLegend,
      scaleSensitivity: state.scaleSensitivity,
      indicatorsOpen: state.indicatorsOpen,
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
function chartGrids(panels, extraRight = 0) {
  const gap = 3;
  const subs = { macd: 12, rsi: 12, stoch: 12, atr: 12 };
  const used = panels.reduce((sum, p) => sum + (subs[p] || 0), 0);
  const price = 100 - 3 - 6 - used - gap * (panels.length - 1);
  const grids = [];
  let top = 3;
  for (const panel of panels) {
    const height = panel === "price" ? price : subs[panel];
    grids.push({ left: 8, right: 62 + extraRight, top: `${top}%`, height: `${height}%` });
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
  const gridRect = () => chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
  // O eixo ocupa todo o gutter à direita do plot, inclusive rótulos e a pílula do PM.
  const onAxis = (e) => {
    const grid = gridRect();
    return e.offsetX > grid.x + grid.width;
  };
  let drag = null;
  zr.on("mousedown", (e) => {
    const grid = gridRect();
    const inAxis = onAxis(e);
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
      const factor = Math.exp((e.offsetY - drag.y) / scaleDivisor());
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
  zr.on("dblclick", (e) => {
    // Duplo clique no eixo: refaz só a escala vertical, sem mexer no X atual.
    if (onAxis(e)) {
      chartInstance.setOption({ yAxis: [{ min: null, max: null }] });
      return;
    }
    if (chartZoomKey) chartZoomMemory.delete(chartZoomKey);
    chartInstance.setOption({ yAxis: [{ min: null, max: null }] });
    chartInstance.dispatchAction({ type: "dataZoom", start: startPct, end: endPct });
  });
}

// Zoom horizontal com a roda, usando a mesma sensibilidade da escala vertical.
function bindHorizontalZoom() {
  const zr = chartInstance.getZr();
  zr.on("mousewheel", (e) => {
    const grid = chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
    if (e.offsetX < grid.x || e.offsetX > grid.x + grid.width) return;
    const dz = chartInstance.getOption().dataZoom?.[0];
    if (!dz || !Number.isFinite(dz.start) || !Number.isFinite(dz.end)) return;
    const ev = e.event;
    const raw = Number(ev?.deltaY) || 0;
    if (!raw) return;
    const delta = raw * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? grid.height : 1);
    ev.preventDefault?.();
    const span = dz.end - dz.start;
    const anchor = Math.max(0, Math.min(1, (e.offsetX - grid.x) / grid.width));
    const nextSpan = Math.max(0.5, Math.min(100, span * Math.exp(delta / scaleDivisor())));
    let nextStart = dz.start + span * anchor - nextSpan * anchor;
    let nextEnd = nextStart + nextSpan;
    if (nextStart < 0) {
      nextEnd -= nextStart;
      nextStart = 0;
    }
    if (nextEnd > 100) {
      nextStart -= nextEnd - 100;
      nextEnd = 100;
    }
    chartInstance.dispatchAction({ type: "dataZoom", start: nextStart, end: nextEnd });
  });
}

const HLINE_COLORS = ["#3b82f6", "#facc15", "#ef4444", "#22c55e", "#a78bfa"];
const HLINE_DEFAULT = HLINE_COLORS[0];

function loadHLines(ticker) {
  try {
    const all = JSON.parse(localStorage.getItem(HLINE_STORAGE) || "{}");
    const list = all && Array.isArray(all[ticker]) ? all[ticker] : [];
    return list
      .filter((l) => l && Number.isFinite(l.price))
      .map((l) => ({
        id: l.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        price: l.price,
        color: typeof l.color === "string" ? l.color : HLINE_DEFAULT,
      }));
  } catch {
    return [];
  }
}

function saveHLines(ticker, list) {
  try {
    const all = JSON.parse(localStorage.getItem(HLINE_STORAGE) || "{}");
    const data = all && typeof all === "object" && !Array.isArray(all) ? all : {};
    data[ticker] = list.map(({ id, price, color }) => ({ id, price, color }));
    localStorage.setItem(HLINE_STORAGE, JSON.stringify(data));
  } catch {
    /* modo privado pode bloquear o localStorage */
  }
}

// Linhas horizontais: Ctrl + H cria no preço do cursor; clicar abre a edição
// (cor e remover) e arrastar move a linha.
function bindHLines(el, ticker, fallbackPrice) {
  chartHLinesAbort?.abort();
  const abort = new AbortController();
  chartHLinesAbort = abort;
  chartPointerY = null;

  const layer = document.createElement("div");
  layer.className = "chart-hlines";
  el.appendChild(layer);
  const menu = document.createElement("div");
  menu.className = "chart-hline-menu";
  menu.hidden = true;
  menu.innerHTML = `<span class="hm-label">Linha</span>`
    + HLINE_COLORS.map((c) => `<button type="button" class="hm-color" data-color="${c}" style="--c:${c}" aria-label="Mudar a cor da linha"></button>`).join("")
    + `<button type="button" class="hm-remove" data-remove>Remover</button>`;
  layer.appendChild(menu);

  let lines = loadHLines(ticker);
  let activeId = null;
  const gridRect = () => chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
  const priceAtOffsetY = (offsetY) => {
    const g = gridRect();
    const y = Math.max(g.y, Math.min(g.y + g.height, offsetY));
    let p = chartInstance.convertFromPixel({ yAxisIndex: 0 }, y);
    if (Array.isArray(p)) p = p[0];
    return Number.isFinite(p) ? p : null;
  };

  const closeMenu = () => {
    menu.hidden = true;
    activeId = null;
  };

  const positionMenu = (item) => {
    const g = gridRect();
    const y = parseFloat(item.el.style.top);
    menu.hidden = false;
    menu.style.left = `${g.x + 10}px`;
    menu.style.top = `${Math.max(g.y + 2, Math.min(y - 42, g.y + g.height - 40))}px`;
  };

  const layout = () => {
    if (!chartInstance) return;
    const g = gridRect();
    for (const item of lines) {
      if (!item.el) continue;
      const y = chartInstance.convertToPixel({ yAxisIndex: 0 }, item.price);
      const visible = Number.isFinite(y) && y >= g.y - 2 && y <= g.y + g.height + 2;
      item.el.hidden = !visible;
      if (!visible) continue;
      item.el.style.left = `${g.x}px`;
      item.el.style.width = `${g.width}px`;
      item.el.style.top = `${y}px`;
      item.el.style.setProperty("--hl", item.color);
      item.label.textContent = axisNum(item.price);
    }
    if (activeId) {
      const item = lines.find((l) => l.id === activeId);
      if (item && !item.el.hidden) positionMenu(item);
      else closeMenu();
    }
  };

  const startDrag = (ev, item) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const startY = ev.clientY;
    let moved = false;
    const onMove = (e) => {
      if (!moved && Math.abs(e.clientY - startY) < 3) return;
      moved = true;
      const p = priceAtOffsetY(e.clientY - el.getBoundingClientRect().top);
      if (p == null) return;
      item.price = p;
      layout();
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (moved) {
        saveHLines(ticker, lines);
        return;
      }
      activeId = item.id;
      menu.querySelector(".hm-label").textContent = `Linha ${axisNum(item.price)}`;
      menu.querySelectorAll(".hm-color").forEach((b) => {
        b.classList.toggle("active", b.dataset.color === item.color);
      });
      positionMenu(item);
    };
    window.addEventListener("mousemove", onMove, { signal: abort.signal });
    window.addEventListener("mouseup", onUp, { signal: abort.signal });
  };

  const render = () => {
    layer.querySelectorAll(".chart-hline").forEach((n) => n.remove());
    for (const item of lines) {
      const line = document.createElement("div");
      line.className = "chart-hline";
      line.dataset.id = item.id;
      line.title = "Arraste para mover · clique para editar";
      const label = document.createElement("span");
      label.className = "chart-hline-label";
      line.appendChild(label);
      line.addEventListener("mousedown", (ev) => startDrag(ev, item), { signal: abort.signal });
      layer.appendChild(line);
      item.el = line;
      item.label = label;
    }
    layout();
  };

  menu.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button");
    const item = lines.find((l) => l.id === activeId);
    if (!btn || !item) return;
    if (btn.dataset.remove != null) {
      lines = lines.filter((l) => l !== item);
    } else if (btn.dataset.color) {
      item.color = btn.dataset.color;
    } else {
      return;
    }
    closeMenu();
    saveHLines(ticker, lines);
    render();
  }, { signal: abort.signal });

  document.addEventListener("mousedown", (ev) => {
    if (menu.hidden || menu.contains(ev.target)) return;
    closeMenu();
  }, { capture: true, signal: abort.signal });

  el.addEventListener("mousemove", (ev) => {
    chartPointerY = ev.clientY - el.getBoundingClientRect().top;
  }, { signal: abort.signal });
  el.addEventListener("mouseleave", () => { chartPointerY = null; }, { signal: abort.signal });

  chartAddHLine = () => {
    const g = gridRect();
    let price = null;
    if (chartPointerY != null && chartPointerY >= g.y && chartPointerY <= g.y + g.height) {
      price = priceAtOffsetY(chartPointerY);
    }
    if (price == null) price = fallbackPrice;
    if (!Number.isFinite(price)) return false;
    closeMenu();
    lines.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      price,
      color: HLINE_DEFAULT,
    });
    saveHLines(ticker, lines);
    render();
    return true;
  };

  // Qualquer repintura (zoom, escala, resize) reposiciona as linhas.
  chartInstance.on("finished", layout);
  render();
}

/* Um arquivo de velas por ativo: a aba Ativos baixa só o papel que está na tela. */
const seriesLoading = new Map();

function loadSeries(a) {
  if (a.candles) return Promise.resolve();
  let pending = seriesLoading.get(a.ticker);
  if (!pending) {
    pending = fetch(`series/${encodeURIComponent(a.ticker)}.json`, { cache: "no-cache" })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((body) => {
        a.candles = body.candles || [];
      })
      .catch((err) => {
        // Libera o memo para que "tentar de novo" busque outra vez.
        seriesLoading.delete(a.ticker);
        throw err;
      });
    seriesLoading.set(a.ticker, pending);
  }
  return pending;
}

/* As velas de 1 h vêm sob demanda: o build não paga esse custo no boot. */
const intradayLoading = new Map();

function loadIntraday(a) {
  if (Array.isArray(a.candles_h)) return Promise.resolve();
  let pending = intradayLoading.get(a.ticker);
  if (!pending) {
    pending = fetch(`/api/intraday?ticker=${encodeURIComponent(a.ticker)}`, { cache: "no-cache" })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((body) => {
        a.candles_h = body.candles || [];
      })
      .catch(() => {
        // Sem intradiário os botões 1H/4H somem e o gráfico fica no diário.
        intradayLoading.delete(a.ticker);
        a.candles_h = [];
      });
    intradayLoading.set(a.ticker, pending);
  }
  return pending;
}

/* Falha de rede não pode virar gráfico vazio: mostra o erro e deixa tentar de novo. */
function showChartError(a, err) {
  chartInstance?.dispose();
  chartInstance = null;
  const host = $("#asset-chart");
  const box = $("#asset-chart-error");
  const legend = $("#chart-legend");
  if (!host || !box) return;
  if (legend) legend.hidden = true;
  host.hidden = true;
  box.hidden = false;
  const reason = err && err.message ? err.message : "erro desconhecido";
  box.innerHTML = `<p>Não foi possível carregar as velas de <b>${esc(a.ticker)}</b>.</p>
    <p class="chart-error-reason">${esc(reason)}</p>
    <button type="button" class="btn primary" id="chart-retry">Tentar de novo</button>`;
  $("#chart-retry").onclick = () => {
    seriesLoading.delete(a.ticker);
    intradayLoading.delete(a.ticker);
    delete a.candles;
    if (Array.isArray(a.candles_h) && !a.candles_h.length) delete a.candles_h;
    host.hidden = false;
    box.hidden = true;
    renderAssetChart(a);
  };
}

function clearChartError() {
  const host = $("#asset-chart");
  const box = $("#asset-chart-error");
  if (!host || !box) return;
  host.hidden = false;
  box.hidden = true;
  box.textContent = "";
}

const pad2 = (n) => String(n).padStart(2, "0");

// Os carimbos são hora de parede (B3 para ações, Brasília para cripto). Toda conta
// de data usa UTC: o fuso e o horário de verão do navegador não entram no cálculo.
function stampMs(s) {
  return s.length === 10 ? Date.parse(s + "T00:00:00Z") : Date.parse(s.replace(" ", "T") + ":00Z");
}

function dayStamp(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function addDays(s, n) {
  return dayStamp(stampMs(s.slice(0, 10)) + n * 86400000);
}

// Passo de calendário do intervalo: mês não tem duração fixa, então usa o mês civil.
function addInterval(s, interval, n = 1) {
  if (interval === "1m") {
    const d = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1 + n, 1));
    return dayStamp(d.getTime());
  }
  const step = { "1h": 3600000, "4h": 14400000, "1d": 86400000, "1w": 604800000 }[interval];
  const ms = stampMs(s) + step * n;
  if (interval !== "1h" && interval !== "4h") return dayStamp(ms);
  const d = new Date(ms);
  return `${dayStamp(ms)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function candleLabel(s, interval) {
  if (interval === "1h" || interval === "4h") {
    return s.slice(8, 10) + "/" + s.slice(5, 7) + " " + s.slice(11, 16);
  }
  if (interval === "1m") return s.slice(0, 4) + "/" + s.slice(5, 7);
  return s.slice(8, 10) + "/" + s.slice(5, 7);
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
  return addDays(row[0], -((new Date(stampMs(row[0])).getUTCDay() + 6) % 7));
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
  const wantsIntraday = state.interval === "1h" || state.interval === "4h";
  const needsSeries = !a.candles;
  const needsIntraday = wantsIntraday && a.class !== "moeda" && !Array.isArray(a.candles_h);
  if (!window.echarts || needsSeries || needsIntraday) {
    Promise.all([
      loadEcharts(),
      needsSeries ? loadSeries(a) : null,
      needsIntraday ? loadIntraday(a) : null,
    ])
      .then(() => renderAssetChart(a))
      .catch((err) => showChartError(a, err));
    return;
  }
  const el = $("#asset-chart");
  chartInstance?.dispose();
  el.replaceChildren();
  // devicePixelRatio mínimo de 2: pavios e grades de 1px saem nítidos em telas Retina.
  chartInstance = echarts.init(el, null, {
    devicePixelRatio: Math.max(2, window.devicePixelRatio || 1),
  });
  clearChartError();
  renderIndicatorToggles();
  const tc = chartColors();
  el.setAttribute("aria-label", `Gráfico de candles de ${a.name} ou ${a.ticker}`);

  const ind = state.indicators;
  // 1H/4H dependem dos candles intradiários, que nem todo ativo tem. Sem eles,
  // os botões ficam ocultos e o gráfico usa o diário.
  const intradayAvailable =
    a.class !== "moeda" && (!Array.isArray(a.candles_h) || a.candles_h.length > 0);
  const interval =
    !intradayAvailable && (state.interval === "1h" || state.interval === "4h") ? "1d" : state.interval;
  const c = intervalCandles(a, interval);
  if (!c.length) {
    showChartError(a, new Error("o ativo não tem velas para este intervalo"));
    return;
  }
  const closes = c.map((r) => r[4]);
  const dates = c.map((r) => r[0]);
  const ohlc = c.map((r) => [r[1], r[4], r[3], r[2]]);
  const last = c.length - 1;
  const lastClose = closes[last];
  // Cripto é cotada em USDT na fonte; o painel converte para BRL pela PTAX.
  // O gráfico fala a mesma língua das velas, então mostra a unidade da fonte.
  const unit = a.price_unit || (a.class === "crypto" ? "USDT" : "R$");
  const cash = (v) => (unit === "USDT" ? `${nf(v, Math.abs(v) < 1 ? 4 : 2)} USDT` : money(v, a.currency));

  const sc = a.scenarios;
  // Nem todo ativo tem cenário em todos os horizontes: só entram os que existem.
  const hs = state.data.horizons.filter((h) => sc?.[h]);
  // Os cenários são medidos em dias: os pontos futuros usam datas, não o passo do intervalo.
  const future = hs.map((h) => addDays(dates[last], h));
  // Espaço vazio depois do último dado para poder arrastar o gráfico adiante,
  // mesmo sem candles futuros (o dataZoom normal para no fim das categorias).
  // Os passos seguem o calendário: semana começa na segunda, mês no dia 1º.
  const blankCount = { "1h": 240, "4h": 240, "1d": 260, "1w": 104, "1m": 36 }[interval];
  const blankStart = future.length ? future[future.length - 1] : dates[last];
  // Em 1H/4H os futuros são datas sem hora: os espaçadores precisam partir da última vela.
  const blankBase = interval === "1h" || interval === "4h" ? dates[last] : blankStart;
  const weekStart = addDays(blankBase, -((new Date(stampMs(blankBase.slice(0, 10))).getUTCDay() + 6) % 7));
  const blanks = [];
  for (let i = 1; i <= blankCount; i++) {
    blanks.push(interval === "1w" ? addInterval(weekStart, "1w", i) : addInterval(blankBase, interval, i));
  }
  const x = [...dates, ...future, ...blanks];
  // Janela inicial legível: ~180 velas; o resto fica acessível arrastando.
  // Se o mesmo ticker/intervalo já foi ajustado (zoom/pan), mantém o enquadramento.
  const visible = 180;
  const start = Math.max(0, last + 1 - visible);
  const defaultStartPct = x.length > 1 ? (start / (x.length - 1)) * 100 : 0;
  const defaultEndPct = x.length > 1 ? ((last + future.length) / (x.length - 1)) * 100 : 100;
  chartZoomKey = `${a.ticker}:${interval}`;
  const savedZoom = chartZoomMemory.get(chartZoomKey);
  const canRestore = Array.isArray(savedZoom)
    && Number.isFinite(savedZoom[0]) && Number.isFinite(savedZoom[1])
    && savedZoom[1] > savedZoom[0] && savedZoom[0] >= 0 && savedZoom[1] <= 100;
  const startPct = canRestore ? savedZoom[0] : defaultStartPct;
  const endPct = canRestore ? savedZoom[1] : defaultEndPct;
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

  const sma20 = ind.sma20 ? movingAverage(closes, 20) : null;
  const sma50 = ind.sma50 ? movingAverage(closes, 50) : null;
  const sma200 = ind.sma200 ? movingAverage(closes, 200) : null;
  const ema9 = ind.ema9 ? exponentialAverage(closes, 9) : null;
  const ema21 = ind.ema21 ? exponentialAverage(closes, 21) : null;
  const ema50 = ind.ema50 ? exponentialAverage(closes, 50) : null;
  const ema200 = ind.ema200 ? exponentialAverage(closes, 200) : null;
  const vwap = ind.vwap ? vwapSeries(c) : null;
  const supertrend = ind.supertrend ? supertrendSeries(c) : null;
  const psar = ind.psar ? parabolicSarSeries(c) : null;
  const bb = ind.bb ? bollingerBands(closes) : null;
  const macd = ind.macd ? macdSeries(closes) : null;
  const rsi = ind.rsi ? relativeStrength(closes) : null;
  const stoch = ind.stoch ? stochasticSeries(c) : null;
  const atr = ind.atr ? averageTrueRange(c) : null;

  const panels = [
    "price",
    ...(ind.macd ? ["macd"] : []),
    ...(ind.rsi ? ["rsi"] : []),
    ...(ind.stoch ? ["stoch"] : []),
    ...(ind.atr ? ["atr"] : []),
  ];
  const gridOf = Object.fromEntries(panels.map((p, i) => [p, i]));
  const gridIndices = panels.map((_, i) => i);
  const lastGrid = panels.length - 1;

  const axisCommon = {
    axisLine: { lineStyle: { color: `rgba(${tc.tint},.09)` } },
    axisTick: { show: false },
    axisLabel: { color: tc.faint, fontSize: 10, fontFamily: "'SF Mono', ui-monospace, monospace" },
    splitLine: { lineStyle: { color: `rgba(${tc.tint},.05)` } },
  };
  const lightLabel = { ...axisCommon.axisLabel, fontSize: 9 };

  // Um dia de volume fora da curva achatava todas as barras com um teto "max * 4,2".
  // O teto agora sai do p98: barras acima dele são cortadas, as demais mantêm a escala.
  const volumes = c.map((r) => r[5]).sort((x, y) => x - y);
  const volCap = volumes.length ? volumes[Math.min(volumes.length - 1, Math.floor(volumes.length * 0.98))] : 0;
  const volMax = volCap > 0 ? volCap * 4.2 : 1;

  // O eixo do volume é invisível e fica no mesmo grid do preço; o teto 4,2x
  // deixa as barras ocupando ~24% da altura, como o volume do TradingView.
  const yAxes = [
    {
      scale: true, gridIndex: 0, position: "right", ...axisCommon,
      axisLine: { show: false },
      axisLabel: { ...axisCommon.axisLabel, formatter: axisNum },
    },
    {
      min: 0, max: volMax,
      gridIndex: 0, position: "right", show: false,
      // O eixo do volume é só escala: sem rótulo no crosshair (senão aparece o volume).
      axisPointer: { label: { show: false } },
    },
  ];
  const axisOf = { price: 0, volume: 1 };
  panels.slice(1).forEach((panel, idx) => {
    const gridIndex = idx + 1;
    axisOf[panel] = yAxes.length;
    if (panel === "macd" || panel === "atr") {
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

  // Preço em destaque no gutter; o PM fica à direita dele, fora do alcance da pílula.
  const markPill = (color, border, size = 9) => ({
    position: "end", distance: 3, color, fontSize: size,
    fontWeight: size > 9 ? 600 : 400,
    backgroundColor: tc.tooltip, padding: [2, 4],
    borderColor: border, borderWidth: 1, borderRadius: 3,
  });
  const pillWidth = (text, size) => {
    const ctx = (pillWidth.ctx ||= document.createElement("canvas").getContext("2d"));
    ctx.font = `600 ${size}px sans-serif`;
    return ctx.measureText(text).width + 10;
  };
  const priceSize = 11;
  const priceText = nf(lastClose, lastClose >= 1000 ? 0 : 2);
  const avgText = showAvgPrice && avgPrice != null ? `PM ${nf(avgPrice, avgPrice >= 1000 ? 0 : 2)}` : "";
  const gutterExtra = avgText ? pillWidth(avgText, 9) + 8 : 0;
  const priceMarks = [];
  if (avgText) {
    priceMarks.push({
      yAxis: avgPrice,
      lineStyle: { color: tc.warn, opacity: 0.7, type: "dashed", width: 1 },
      label: {
        ...markPill(tc.warn, tc.warn),
        distance: 3 + pillWidth(priceText, priceSize) + 5,
        formatter: avgText,
      },
    });
  }
  priceMarks.push({
    yAxis: lastClose,
    lineStyle: { color: `rgba(${tc.tint},.4)`, type: "dashed", width: 1 },
    label: { ...markPill(tc.text, `rgba(${tc.tint},.45)`, priceSize), formatter: priceText },
  });

  const series = [
    {
      type: "candlestick",
      data: ohlc,
      xAxisIndex: 0,
      yAxisIndex: 0,
      // Corpo em ~72% do slot e pavio de 1px, como no TradingView; borda da mesma
      // cor preenche o corpo quando o zoom-out deixa a vela com poucos pixels.
      barWidth: "72%",
      barMinWidth: 1,
      itemStyle: {
        color: tc.pos, color0: tc.neg,
        borderColor: tc.pos, borderColor0: tc.neg,
        borderWidth: 1,
      },
      emphasis: { disabled: true },
      markLine: { silent: true, symbol: "none", animation: false, data: priceMarks },
    },
  ];

  const priceLines = [
    ["sma20", ind.sma20, "SMA20", sma20, "#38bdf8", 0.7],
    ["sma50", ind.sma50, "SMA50", sma50, "#7dd3fc", 0.75],
    ["sma200", ind.sma200, "SMA200", sma200, "#a78bfa", 0.7],
    ["ema9", ind.ema9, "EMA9", ema9, "#22d3ee", 0.8],
    ["ema21", ind.ema21, "EMA21", ema21, "#fbbf24", 0.8],
    ["ema50", ind.ema50, "EMA50", ema50, "#c084fc", 0.75],
    ["ema200", ind.ema200, "EMA200", ema200, "#e879f9", 0.7],
    ["vwap", ind.vwap, "VWAP20", vwap, "#facc15", 0.75],
  ];
  priceLines.forEach(([key, on, name, data, color, opacity]) => {
    if (!on) return;
    series.push({
      name, type: "line", data, xAxisIndex: 0, yAxisIndex: 0,
      symbol: "none", smooth: false,
      lineStyle: { width: 1, color: indColor(key, color), opacity }, silent: true,
    });
  });
  if (ind.supertrend) {
    series.push(
      {
        name: "Supertrend alta", type: "line", data: supertrend.up, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1.4, color: tc.pos }, silent: true,
      },
      {
        name: "Supertrend baixa", type: "line", data: supertrend.down, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1.4, color: tc.neg }, silent: true,
      },
    );
  }
  if (ind.psar) {
    series.push({
      name: "PSAR", type: "scatter", data: psar, xAxisIndex: 0, yAxisIndex: 0,
      symbolSize: 3, itemStyle: { color: indColor("psar", "#f472b6"), opacity: 0.9 }, silent: true,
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
        symbol: "none", lineStyle: { opacity: 0 }, areaStyle: { color: `rgba(${tc.tint},.08)` }, silent: true,
      },
      {
        name: "BB média", type: "line", data: bb.mid, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: tc.muted, opacity: 0.6 }, silent: true,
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
          lineStyle: { color: `rgba(${tc.tint},.18)`, type: "dashed" },
          label: { show: false },
        },
      },
      {
        name: "P10–P90", type: "line", data: band, stack: "fan", xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { opacity: 0 },
        areaStyle: { color: `rgba(${tc.accentRgb},.12)` }, silent: true,
      },
      {
        id: "p50",
        name: "P50", type: "line", data: p50, xAxisIndex: 0, yAxisIndex: 0,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: tc.accent, opacity: 0.8 }, silent: true,
      },
    );
  }

  if (ind.volume) {
    series.push({
      type: "bar", data: c.map((r) => Math.min(r[5], volCap)), xAxisIndex: 0, yAxisIndex: axisOf.volume,
      barWidth: "55%", z: 1, silent: true,
      itemStyle: { color: (p) => (c[p.dataIndex][4] >= c[p.dataIndex][1] ? `rgba(${tc.posRgb},.28)` : `rgba(${tc.negRgb},.28)`) },
    });
  }

  if (ind.macd) {
    const gi = gridOf.macd;
    series.push(
      {
        type: "bar", data: macd.hist, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        itemStyle: { color: (p) => (p.value >= 0 ? `rgba(${tc.posRgb},.55)` : `rgba(${tc.negRgb},.55)`) },
        silent: true,
      },
      {
        name: "MACD", type: "line", data: macd.dif, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        symbol: "none", lineStyle: { width: 1, color: tc.accent }, silent: true,
      },
      {
        name: "Sinal", type: "line", data: macd.dea, xAxisIndex: gi, yAxisIndex: axisOf.macd,
        symbol: "none", lineStyle: { width: 1, color: tc.warn, opacity: 0.8 }, silent: true,
      },
    );
  }
  if (ind.rsi) {
    const gi = gridOf.rsi;
    series.push({
      name: "RSI", type: "line", data: rsi, xAxisIndex: gi, yAxisIndex: axisOf.rsi,
      symbol: "none", lineStyle: { width: 1, color: tc.warn }, silent: true,
      markLine: {
        silent: true, symbol: "none", label: { show: false },
        lineStyle: { color: `rgba(${tc.tint},.16)`, type: "dashed" },
        data: [{ yAxis: 70 }, { yAxis: 30 }],
      },
    });
  }
  if (ind.stoch) {
    const gi = gridOf.stoch;
    series.push(
      {
        name: "%K", type: "line", data: stoch.k, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, color: indColor("stoch", "#f472b6") }, silent: true,
        markLine: {
          silent: true, symbol: "none", label: { show: false },
          lineStyle: { color: `rgba(${tc.tint},.16)`, type: "dashed" },
          data: [{ yAxis: 80 }, { yAxis: 20 }],
        },
      },
      {
        name: "%D", type: "line", data: stoch.d, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, type: "dashed", color: tc.accent, opacity: 0.8 }, silent: true,
      },
      {
        name: "%J", type: "line", data: stoch.j, xAxisIndex: gi, yAxisIndex: axisOf.stoch,
        symbol: "none", lineStyle: { width: 1, type: "dotted", color: tc.violet }, silent: true,
      },
    );
  }
  if (ind.atr) {
    const gi = gridOf.atr;
    series.push({
      name: "ATR", type: "line", data: atr, xAxisIndex: gi, yAxisIndex: axisOf.atr,
      symbol: "none", lineStyle: { width: 1, color: indColor("atr", "#fca5a5") }, silent: true,
    });
  }

  const legendEl = $("#chart-legend");
  // Números sem o prefixo da moeda: o ticker/intervalo já dão o contexto na legenda.
  const px = (v) => nf(v, Math.abs(v) < 1 ? 4 : 2);
  const volText = (v) =>
    v >= 1e9 ? `${nf(v / 1e9, 1)} bi`
      : v >= 1e6 ? `${nf(v / 1e6, 1)} mi`
        : v >= 1e3 ? `${nf(v / 1e3, 1)} mil`
          : nf(v, 0);
  // Indicadores ligados viram a segunda linha da legenda, como no TradingView.
  const hoverExtras = (i) => {
    const extra = [];
    const extraLines = [
      [ind.sma20, "SMA20", sma20],
      [ind.sma50, "SMA50", sma50],
      [ind.sma200, "SMA200", sma200],
      [ind.ema9, "EMA9", ema9],
      [ind.ema21, "EMA21", ema21],
      [ind.ema50, "EMA50", ema50],
      [ind.ema200, "EMA200", ema200],
      [ind.vwap, "VWAP20", vwap],
    ];
    extraLines.forEach(([on, name, data]) => {
      if (on && data[i] != null) extra.push(`${name} ${px(data[i])}`);
    });
    if (ind.supertrend && supertrend.up[i] != null) extra.push(`Supertrend ${px(supertrend.up[i])} (alta)`);
    if (ind.supertrend && supertrend.down[i] != null) extra.push(`Supertrend ${px(supertrend.down[i])} (baixa)`);
    if (ind.psar && psar[i] != null) extra.push(`PSAR ${px(psar[i])}`);
    if (ind.bb && bb.mid[i] != null) extra.push(`BB ${px(bb.lower[i])}–${px(bb.upper[i])}`);
    if (ind.macd && macd.dif[i] != null) extra.push(`MACD ${nf(macd.dif[i], 3)} · sinal ${nf(macd.dea[i], 3)}`);
    if (ind.rsi && rsi[i] != null) extra.push(`RSI ${nf(rsi[i], 1)}`);
    if (ind.stoch && stoch.k[i] != null) extra.push(`Stoch %K ${nf(stoch.k[i], 1)} · %D ${nf(stoch.d[i], 1)} · %J ${nf(stoch.j[i], 1)}`);
    if (ind.atr && atr[i] != null) extra.push(`ATR ${nf(atr[i], 2)}`);
    return extra.join(" · ");
  };
  const legendHtml = (i) => {
    if (!Number.isFinite(i) || i < 0) i = last;
    if (i > last) {
      // Fora do último nó do leque a projeção se repete: não some ao passar o mouse.
      const k = Math.max(0, Math.min(i - last - 1, future.length - 1));
      const h = hs[k];
      const s = h != null ? sc[h] : null;
      if (s) {
        return `<span class="clg-ticker">${esc(a.ticker)}</span>`
          + `<span class="clg-dim">projeção ${h}d</span>`
          + `<span><span class="clg-key">P10</span><span class="clg-val">${px(s.p10_price)}</span></span>`
          + `<span><span class="clg-key">P50</span><span class="clg-val">${px(s.p50_price)}</span></span>`
          + `<span><span class="clg-key">P90</span><span class="clg-val">${px(s.p90_price)}</span></span>`
          + `<span class="clg-dim">${nf(s.prob_up, 0)}% de alta</span>`;
      }
      i = last;
    }
    const row = c[i];
    const prev = i > 0 ? c[i - 1][4] : row[1];
    const chg = prev ? ((row[4] - prev) / prev) * 100 : 0;
    const extra = hoverExtras(i);
    return `<span class="clg-ticker">${esc(a.ticker)}</span>`
      + `<span class="clg-dim">${interval.toUpperCase()} · ${candleLabel(row[0], interval)}</span>`
      + `<span><span class="clg-key">A</span><span class="clg-val">${px(row[1])}</span></span>`
      + `<span><span class="clg-key">Mx</span><span class="clg-val">${px(row[2])}</span></span>`
      + `<span><span class="clg-key">Mn</span><span class="clg-val">${px(row[3])}</span></span>`
      + `<span><span class="clg-key">F</span><span class="clg-val">${px(row[4])}</span></span>`
      + `<span class="clg-chg ${chg >= 0 ? "pos" : "neg"}">${chg > 0 ? "+" : ""}${nf(chg, 2)}%</span>`
      + (ind.volume ? `<span class="clg-dim">vol ${volText(row[5])}</span>` : "")
      + (extra ? `<span class="clg-extra">${extra}</span>` : "");
  };

  chartInstance.setOption({
    animation: false,
    backgroundColor: "transparent",
    grid: chartGrids(panels, gutterExtra),
    // Crosshair em cruz: linha vertical em todos os painéis e rótulos nos eixos,
    // como no TradingView. O texto da vela fica na legenda fixa acima do canvas.
    axisPointer: {
      type: "cross",
      link: [{ xAxisIndex: "all" }],
      snap: true,
      lineStyle: { color: `rgba(${tc.tint},.45)`, width: 1, type: "dashed" },
      crossStyle: { color: `rgba(${tc.tint},.45)`, width: 1, type: "dashed" },
      label: {
        backgroundColor: tc.surface3,
        borderColor: tc.border,
        borderWidth: 1,
        color: tc.text,
        fontSize: 10,
        padding: [3, 5],
      },
    },
    tooltip: {
      trigger: "axis",
      // O box flutuante sai de cena: a leitura da vela fica na legenda fixa.
      // O tooltip permanece só para acionar o crosshair e os rótulos dos eixos.
      backgroundColor: "transparent",
      borderWidth: 0,
      padding: 0,
      formatter: () => "",
      axisPointer: {
        type: "cross",
        label: {
          backgroundColor: tc.surface3,
          borderColor: tc.border,
          borderWidth: 1,
          color: tc.text,
          fontSize: 10,
          padding: [3, 5],
          formatter: (p) => {
            // Eixo de preço: número; eixo de tempo: categoria (data).
            if (typeof p.value === "number") return axisNum(p.value);
            const v = String(p.value ?? "");
            // Datas do leque não têm hora: rótulo curto qualquer que seja o intervalo.
            return v.length === 10 ? v.slice(8, 10) + "/" + v.slice(5, 7) : candleLabel(v, interval);
          },
        },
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
      // Grade vertical como no TradingView: linhas sutis alinhadas aos rótulos.
      splitLine: { show: true, interval: "auto", lineStyle: { color: `rgba(${tc.tint},.06)` } },
    })),
    yAxis: yAxes,
    dataZoom: [{
      type: "inside",
      xAxisIndex: gridIndices,
      start: startPct,
      end: endPct,
      zoomOnMouseWheel: false,
    }],
    series,
  });

  bindPriceScale(el, startPct, endPct);
  bindHorizontalZoom();
  bindHLines(el, a.ticker, lastClose);

  // Legenda fixa: opcional (config do gráfico), segue a vela sob o cursor.
  if (legendEl) {
    legendEl.hidden = !state.showLegend;
    legendEl.innerHTML = legendHtml(last);
    if (state.showLegend) {
      const zr = chartInstance.getZr();
      zr.on("mousemove", (e) => {
        // Vale qualquer painel: a legenda reage inclusive sobre RSI, MACD e afins.
        const model = chartInstance.getModel();
        let gi = -1;
        for (let k = 0; k < panels.length; k += 1) {
          const g = model.getComponent("grid", k).coordinateSystem.getRect();
          if (
            e.offsetX >= g.x && e.offsetX <= g.x + g.width
            && e.offsetY >= g.y - 6 && e.offsetY <= g.y + g.height + 6
          ) { gi = k; break; }
        }
        if (gi < 0) return;
        let i = chartInstance.convertFromPixel({ xAxisIndex: gi }, e.offsetX);
        if (Array.isArray(i)) i = i[0];
        if (Number.isFinite(i)) legendEl.innerHTML = legendHtml(Math.round(i));
      });
      zr.on("globalout", () => { legendEl.innerHTML = legendHtml(last); });
    }
  }

  // Régua: Shift + arrastar mede a variação de preço na vertical, como no TradingView.
  chartMeasureAbort?.abort();
  const measureAbort = new AbortController();
  chartMeasureAbort = measureAbort;
  const measureEl = document.createElement("div");
  measureEl.className = "chart-measure";
  el.appendChild(measureEl);
  let measure = null;
  let measuring = false;

  const gridRect = () => chartInstance.getModel().getComponent("grid", 0).coordinateSystem.getRect();
  const indexAt = (clientX) => {
    const offsetX = clientX - el.getBoundingClientRect().left;
    let i = chartInstance.convertFromPixel({ xAxisIndex: 0 }, offsetX);
    if (Array.isArray(i)) i = i[0];
    // O limite é a janela inteira (inclusive projeções e o espaço à frente).
    return Number.isFinite(i) ? Math.max(0, Math.min(x.length - 1, Math.round(i))) : null;
  };
  // A variação vem da posição vertical do cursor, não do fechamento do candle.
  const priceAt = (clientY) => {
    const g = gridRect();
    const offsetY = Math.max(g.y, Math.min(g.y + g.height, clientY - el.getBoundingClientRect().top));
    let p = chartInstance.convertFromPixel({ yAxisIndex: 0 }, offsetY);
    if (Array.isArray(p)) p = p[0];
    return Number.isFinite(p) ? p : null;
  };

  const drawMeasure = () => {
    if (!measure) {
      measureEl.replaceChildren();
      return;
    }
    const i0 = Math.min(measure.i0, measure.i1);
    const i1 = Math.max(measure.i0, measure.i1);
    const p0 = measure.p0;
    const p1 = measure.p1;
    const pct = p0 ? ((p1 - p0) / p0) * 100 : 0;
    const cls = pct >= 0 ? "pos" : "neg";
    const x0 = chartInstance.convertToPixel({ xAxisIndex: 0 }, i0);
    const x1 = chartInstance.convertToPixel({ xAxisIndex: 0 }, i1);
    const y0 = chartInstance.convertToPixel({ yAxisIndex: 0 }, p0);
    const y1 = chartInstance.convertToPixel({ yAxisIndex: 0 }, p1);
    const left = Math.min(x0, x1);
    const width = Math.max(1, Math.abs(x1 - x0));
    const bars = i1 - i0;
    const tagY = Math.max(20, Math.min(Math.min(y0, y1) - 18, el.clientHeight - 20));
    const tagX = Math.max(120, Math.min((x0 + x1) / 2, el.clientWidth - 120));
    measureEl.innerHTML =
      `<i class="m-area ${cls}" style="left:${left}px;top:${Math.min(y0, y1)}px;width:${width}px;height:${Math.max(1, Math.abs(y1 - y0))}px"></i>`
      + `<i class="m-vline" style="left:${x0}px"></i><i class="m-vline" style="left:${x1}px"></i>`
      + `<i class="m-hline" style="left:${left}px;top:${y0}px;width:${width}px"></i>`
      + `<i class="m-hline" style="left:${left}px;top:${y1}px;width:${width}px"></i>`
      + `<span class="m-tag ${cls}" style="left:${tagX}px;top:${tagY}px">`
      + `<b>${pct > 0 ? "+" : ""}${nf(pct, 2)}%</b>`
      + `<span>${px(p0)} → ${px(p1)}${bars ? ` · ${bars} ${bars === 1 ? "barra" : "barras"}` : ""}</span></span>`;
  };

  const onMeasureDown = (ev) => {
    if (!ev.shiftKey) {
      if (measure) {
        measure = null;
        drawMeasure();
      }
      return;
    }
    const i = indexAt(ev.clientX);
    const p = priceAt(ev.clientY);
    if (i == null || p == null) return;
    // Capturado antes do ECharts: sem isso o gráfico também deslizaria junto.
    ev.preventDefault();
    ev.stopPropagation();
    measure = { i0: i, i1: i, p0: p, p1: p };
    measuring = true;
    drawMeasure();
  };
  const onMeasureMove = (ev) => {
    if (!measuring || !measure) return;
    const i = indexAt(ev.clientX);
    const p = priceAt(ev.clientY);
    if (i == null || p == null) return;
    measure.i1 = i;
    measure.p1 = p;
    drawMeasure();
  };
  el.addEventListener("mousedown", onMeasureDown, { capture: true, signal: measureAbort.signal });
  // Na window: arrastar para fora do gráfico continua medindo, com clamp nas bordas.
  window.addEventListener("mousemove", onMeasureMove, { signal: measureAbort.signal });
  window.addEventListener("mouseup", () => { measuring = false; }, { signal: measureAbort.signal });
  chartClearMeasure = () => {
    if (!measure) return false;
    measure = null;
    drawMeasure();
    return true;
  };

  // Guarda o enquadramento para sobreviver a troca de indicador, altura e expandir.
  chartInstance.on("dataZoom", () => {
    const dz = chartInstance.getOption().dataZoom?.[0];
    if (!dz || !Number.isFinite(dz.start) || !Number.isFinite(dz.end)) return;
    chartZoomMemory.set(chartZoomKey, [dz.start, dz.end]);
    if (chartZoomMemory.size > 24) chartZoomMemory.delete(chartZoomMemory.keys().next().value);
    chartClearMeasure?.();
  });

  document.querySelectorAll("[data-interval]").forEach((b) => {
    const needsIntraday = b.dataset.interval === "1h" || b.dataset.interval === "4h";
    b.hidden = needsIntraday && !intradayAvailable;
    const on = b.dataset.interval === interval;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  const symbol = a.class === "moeda"
    ? "FX_IDC:" + a.ticker
    : (a.class === "crypto" ? "BINANCE:" : "BMFBOVESPA:") + a.ticker;
  const tv = $("#tv-link");
  tv.href = "https://www.tradingview.com/chart/?symbol=" + encodeURIComponent(symbol);
  tv.title = `Abrir ${a.ticker} no TradingView`;
}

function resetChartView() {
  if (chartZoomKey) chartZoomMemory.delete(chartZoomKey);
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
    const color = ratio >= 0.7 ? cssVar("--pos") : ratio >= 0.4 ? cssVar("--accent") : cssVar("--neg");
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

  const src = a.fundamentals ? "fundamentus" : "sem dados";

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

let binancePolling = false;

/* A conta Binance sai do build (API assinada é lenta): a aba busca em /api/binance
   e mostra o spinner até ela responder, sem segurar o resto do painel. */
function renderBinancePending() {
  const summary = $("#binance-summary");
  const holdings = $("#binance-holdings");
  summary.classList.remove("account-hero--error");
  summary.innerHTML = `
    <div class="account-loading">
      <span class="account-spinner" aria-hidden="true"></span>
      <div>
        <b>Lendo a conta Binance</b>
        <p>Spot e Simple Earn pela API assinada. O resto do painel já está pronto.</p>
      </div>
    </div>`;
  holdings.hidden = true;
  pollBinance();
}

function pollBinance() {
  if (binancePolling) return;
  binancePolling = true;
  const tick = async () => {
    try {
      const s = await (await fetch("/api/binance", { cache: "no-store" })).json();
      if (s.status === "ready") {
        state.data.binance = s.account;
      } else if (s.status === "error") {
        state.data.binance = {
          ok: false,
          configured: true,
          reason: "Não foi possível ler a conta Binance.",
          detail: s.error,
        };
      } else {
        setTimeout(tick, 700);
        return;
      }
    } catch (_) {
      setTimeout(tick, 1500);
      return;
    }
    binancePolling = false;
    if (state.view === "binance") renderBinance(state.data);
  };
  tick();
}

function renderBinance(d) {
  const b = d.binance;
  if (b && b.pending) return renderBinancePending();
  const summary = $("#binance-summary");
  const holdings = $("#binance-holdings");
  summary.classList.toggle("account-hero--error", !b || !b.ok);

  if (!b || !b.ok) {
    const failed = Boolean(b && b.configured !== false);
    const title = !b
      ? "Sem dados da Binance"
      : failed
        ? "Não foi possível ler a conta Binance"
        : "Conta Binance não disponível";
    summary.innerHTML = `
      <div class="panel-title" style="grid-column:1/-1">
        <h2>Conta Binance</h2><span class="hint">spot · somente leitura</span>
      </div>
      <div class="account-error ${failed ? "is-fail" : ""}">
        <div class="account-error-head">
          <i class="account-error-dot"></i>
          <b>${title}</b>
          ${b?.code ? `<span class="account-error-code">HTTP ${esc(b.code)}</span>` : ""}
        </div>
        <p>${esc(b?.reason || "O payload não trouxe dados da Binance.")}</p>
        ${!b || b.configured === false
          ? `<p class="faint">A aba usa a API da Binance; a carteira do CSV continua funcionando normalmente.</p>`
          : ""}
        ${b?.detail
          ? `<details class="methodology"><summary>Detalhes técnicos</summary><p class="mono">${esc(b.detail)}</p></details>`
          : ""}
      </div>`;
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
  const bc = chartColors();
  const binancePalette = [cssVar("--bnb", "#f0b90b"), bc.accent, bc.pos, bc.violet, bc.muted];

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
        backgroundColor: bc.tooltip,
        borderColor: bc.border,
        padding: [8, 11],
        textStyle: { color: bc.text, fontSize: 11.5, fontFamily: "-apple-system, 'SF Pro Text', sans-serif" },
        formatter: (p) => `<b>${p.name}</b><br/>US$ ${nf(p.value)} · ${nf(p.percent, 1)}%`,
      },
      series: [{
        type: "pie",
        radius: ["58%", "90%"],
        center: ["50%", "50%"],
        startAngle: 90,
        itemStyle: { borderColor: bc.surface, borderWidth: 2 },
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

function localTrades() {
  try {
    const raw = localStorage.getItem(TRADES_STORAGE);
    const body = raw ? JSON.parse(raw) : null;
    const trades = Array.isArray(body) ? body : body?.trades;
    return Array.isArray(trades) ? trades : [];
  } catch {
    return [];
  }
}

function saveLocalTrades(trades) {
  try {
    localStorage.setItem(TRADES_STORAGE, JSON.stringify({
      version: 1,
      updated_at: new Date().toISOString(),
      trades,
    }));
  } catch {
    /* sem localStorage as negociações valem só para esta sessão */
  }
}

function tradeKey(trade) {
  return [
    trade.date, trade.side, trade.ticker,
    Number(trade.qty), Number(trade.price), trade.market || "", trade.broker || "",
  ].join("|");
}

/* Um novo import só acrescenta ocorrências que ainda não existem: um export
   sobreposto não duplica, mas duas operações idênticas no mesmo dia continuam
   valendo duas. */
function mergeTrades(existing, incoming) {
  const counts = new Map();
  existing.forEach((trade) => {
    const key = tradeKey(trade);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const added = [];
  const seen = new Map();
  incoming.forEach((trade) => {
    const key = tradeKey(trade);
    const occurrence = (seen.get(key) || 0) + 1;
    seen.set(key, occurrence);
    if (occurrence > (counts.get(key) || 0)) added.push(trade);
  });
  const trades = [...existing, ...added].sort((a, b) =>
    String(a.date).localeCompare(String(b.date))
    || String(a.ticker).localeCompare(String(b.ticker)));
  return { trades, added };
}

function tradeRange(trades) {
  if (!trades.length) return "";
  const dates = trades.map((trade) => String(trade.date)).sort();
  return `${irDate(dates[0])} a ${irDate(dates[dates.length - 1])}`;
}

function localProfile() {
  try {
    const value = localStorage.getItem(PROFILE_STORAGE);
    return PROFILES.some(([k]) => k === value) ? value : null;
  } catch {
    return null;
  }
}

function saveLocalProfile(profile) {
  try {
    localStorage.setItem(PROFILE_STORAGE, profile);
  } catch {
    /* sem localStorage o perfil vale só para esta sessão */
  }
}

function localLlm() {
  try {
    const value = localStorage.getItem(LLM_STORAGE);
    return value === "1" ? true : value === "0" ? false : null;
  } catch {
    return null;
  }
}

function saveLocalLlm(on) {
  try {
    localStorage.setItem(LLM_STORAGE, on ? "1" : "0");
  } catch {
    /* sem localStorage a escolha vale só para esta sessão */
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

function dataTradesPanelHtml() {
  const s = state.dados;
  if (!s.available) return "";
  const stored = localTrades();
  return tradeImportPanel({
    scope: "data",
    stored,
    busy: s.busy,
    title: "Importar negociações",
    hint: ".xlsx ou .csv exportado pela B3",
    note: stored.length
      ? " As posições abaixo são calculadas a partir dessas negociações."
      : " Importe para preencher a carteira e reaproveitar o histórico na aba IR.",
    extra: stored.length
      ? `<div class="data-trades-line">
          <span class="hint">Essas negociações também são reaproveitadas na aba IR.</span>
          <button class="btn" data-trades-clear>Limpar negociações</button>
        </div>`
      : "",
  });
}

function renderData() {
  const s = state.dados;
  const canSave = s.available && !s.busy;

  $("#data-trades-panel").innerHTML = dataTradesPanelHtml();
  $("#data-editor").innerHTML = `
    <div class="panel-title">
      <h2>Posições da carteira</h2>
      <div class="data-buttons">
        <span class="hint" id="data-status"></span>
        <button class="btn" data-row-add ${s.available ? "" : "disabled"}>Adicionar</button>
        ${s.available ? `
        <button class="btn" data-data-export ${s.rows.length ? "" : "disabled"}>Exportar</button>
        <button class="btn" data-data-import>Importar</button>
        <input id="data-import" type="file" accept="application/json,.json" hidden>` : ""}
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
  $("#data-profile-panel").innerHTML = `
    <div class="panel-title">
      <h2>Perfil de risco</h2>
      <span class="hint">ajusta os tetos e o rigor das sugestões da aba IA</span>
    </div>
    <div class="seg" role="group" aria-label="Perfil de risco">
      ${PROFILES.map(([key, label]) => `<button class="seg-btn ${s.profile === key ? "active" : ""}"
        data-profile="${key}" aria-pressed="${s.profile === key}" ${s.available ? "" : "disabled"}>${label}</button>`).join("")}
    </div>`;
  const canToggle = s.available && s.llm_available && !s.busy;
  $("#data-llm-panel").innerHTML = `
    <div class="panel-title">
      <h2>IA generativa</h2>
      <span class="hint">${s.llm_available
        ? `reescreve o resumo do diagnóstico com ${esc(s.llm_model)} · Salvar aplica`
        : "configure LLM_API_KEY no .env para habilitar"}</span>
    </div>
    <div class="seg" role="group" aria-label="IA generativa">
      <button class="seg-btn ${s.llm ? "" : "active"}" data-llm-value="0"
        aria-pressed="${!s.llm}" ${canToggle ? "" : "disabled"}>Desligada</button>
      <button class="seg-btn ${s.llm ? "active" : ""}" data-llm-value="1"
        aria-pressed="${s.llm}" ${canToggle ? "" : "disabled"}>Ligada</button>
    </div>`;
  $("#data-theme-panel").innerHTML = `
    <div class="panel-title">
      <h2>Tema</h2>
      <span class="hint">aplica na hora e fica salvo neste navegador</span>
    </div>
    <div class="seg theme-seg" role="group" aria-label="Tema do site">
      ${THEMES.map((t) => `<button class="seg-btn ${currentTheme() === t.key ? "active" : ""}"
        data-theme="${t.key}" aria-pressed="${currentTheme() === t.key}">
        <i class="swatch" style="background:${t.swatch}"></i>${t.label}</button>`).join("")}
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

/* Sincroniza a carteira salva no navegador antes da primeira pintura e devolve
   o payload recalculado, para o painel nunca exibir o total de exemplo. */
async function syncLocalPortfolio() {
  const s = state.dados;
  let out;
  try {
    out = await fetchPortfolio();
  } catch (err) {
    s.available = false;
    s.error = "Editor indisponível: " + err.message;
    s.rows = [];
    return null;
  }
  s.available = true;
  s.rows = out.rows;
  s.profile = localProfile() || out.profile || "moderado";
  s.llm_available = out.llm_available === true;
  s.llm_model = out.llm_model || "";
  const actualLlm = state.data?.ai?.mode === "llm";
  s.llm = s.llm_available ? (localLlm() ?? actualLlm) : false;
  const sameConfig = s.profile === out.profile && s.llm === actualLlm;
  const stored = localRows();
  if (!stored && sameConfig) return null;
  // Iguais às do servidor: o data.json já reflete essas posições, não há o que recalcular.
  if (stored && sameRows(stored, out.rows) && sameConfig) {
    s.local = true;
    return null;
  }
  try {
    const res = await postPortfolio({ rows: stored || out.rows, profile: s.profile, llm: s.llm });
    s.rows = res.rows;
    s.profile = res.profile || s.profile;
    s.llm = s.llm_available && res.llm === true;
    saveLocalProfile(s.profile);
    saveLocalLlm(s.llm);
    s.local = Boolean(stored);
    return res.payload;
  } catch {
    s.message = "carteira salva no navegador inválida — usando a carteira de exemplo";
    return null;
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
    const res = await postPortfolio({ rows: s.rows, profile: s.profile, llm: s.llm });
    s.rows = res.rows;
    s.profile = res.profile || s.profile;
    s.llm = s.llm_available && res.llm === true;
    s.dirty = false;
    s.local = true;
    saveLocalRows(res.rows);
    saveLocalProfile(s.profile);
    saveLocalLlm(s.llm);
    s.message = "aplicado e salvo neste navegador";
    applyPayload(res.payload);
  } catch (err) {
    s.error = err.message;
  } finally {
    s.busy = false;
    renderData();
  }
}

function exportData() {
  const rows = state.dados.rows;
  const body = { version: 1, exported_at: new Date().toISOString(), rows };
  const blob = new Blob([JSON.stringify(body, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `carteira-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  state.dados.message = "backup exportado";
  updateDataStatus();
}

async function importData(file) {
  const s = state.dados;
  try {
    const body = JSON.parse(await file.text());
    const rows = Array.isArray(body) ? body : body.rows;
    if (!Array.isArray(rows) || !rows.length) throw new Error("o arquivo não tem posições");
    // O servidor valida e normaliza de novo ao salvar; aqui só carregamos o rascunho.
    s.rows = rows.map((row) => ({
      ticker: String(row.ticker ?? ""),
      class: String(row.class ?? "acao"),
      qty: row.qty ?? "",
      avg_price: row.avg_price ?? "",
      currency: String(row.currency ?? "BRL"),
    }));
    s.dirty = true;
    s.error = "";
    s.message = "carteira importada — confira e salve";
  } catch (err) {
    s.error = "importação falhou: " + err.message;
  }
  renderData();
}

async function postTradesFile(file) {
  const payload = await fileToBase64(file);
  const resp = await fetch("/api/trades", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, data: payload }),
  });
  const out = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(out.error || `HTTP ${resp.status}`);
  return out;
}

/* Posições atuais a partir do relatório: ativos com quantidade zerada saem, e as
   linhas sem negociação (cripto, caixa) são preservadas. */
function rowsFromTrades(report, existing) {
  const traded = new Set();
  const rows = [];
  for (const asset of report.assets || []) {
    traded.add(asset.ticker);
    if (!(Number(asset.qty) > 1e-9)) continue;
    rows.push({
      ticker: asset.ticker,
      class: IR_CLASS[asset.type] || "acao",
      qty: Number(asset.qty),
      avg_price: Number(asset.avg_price),
      currency: "BRL",
    });
  }
  const keep = existing.filter((row) => !traded.has(String(row.ticker || "").toUpperCase()));
  return [...rows, ...keep];
}

async function importTrades(file) {
  const s = state.dados;
  if (!file || s.busy || !s.available) return;
  if (file.size > IR_MAX_BYTES) {
    s.error = `Arquivo de ${nf(file.size / 1_000_000, 1)} MB. O limite é 8 MB.`;
    return renderData();
  }
  s.busy = true;
  s.error = "";
  s.message = "";
  renderData();
  try {
    const out = await postTradesFile(file);
    const incoming = Array.isArray(out.trades) ? out.trades : [];
    if (!incoming.length) throw new Error("nenhuma negociação encontrada no arquivo");
    const { trades, added } = mergeTrades(localTrades(), incoming);
    const report = await requestIr({ trades, types: state.ir.types, losses: state.ir.losses });
    saveLocalTrades(trades);
    renderedViews.delete("ir");
    // Numa carteira ainda de exemplo, o import substitui as linhas fictícias;
    // numa carteira já salva, preserva ativos sem negociação (cripto, caixa).
    const base = s.local || s.dirty ? s.rows : [];
    s.rows = rowsFromTrades(report, base);
    s.dirty = true;
    const ignored = out.skipped ? ` · ${out.skipped} linha(s) ignorada(s)` : "";
    s.message = added.length
      ? `${added.length} nova(s) negociação(ões) de ${incoming.length} no arquivo${ignored} — confira e salve`
      : `nenhuma negociação nova: as ${incoming.length} do arquivo já estavam salvas${ignored}`;
  } catch (err) {
    s.error = "importação de negociações falhou: " + err.message;
  } finally {
    s.busy = false;
    renderData();
  }
}

async function applyStoredTrades() {
  const s = state.dados;
  const trades = localTrades();
  if (!trades.length || s.busy || !s.available) return;
  s.busy = true;
  s.error = "";
  s.message = "";
  renderData();
  try {
    const report = await requestIr({ trades, types: state.ir.types, losses: state.ir.losses });
    const base = s.local || s.dirty ? s.rows : [];
    s.rows = rowsFromTrades(report, base);
    s.dirty = true;
    s.message = "posições recalculadas a partir das negociações salvas — confira e salve";
  } catch (err) {
    s.error = "falha ao aplicar as negociações salvas: " + err.message;
  } finally {
    s.busy = false;
    renderData();
  }
}

function clearLocalTrades() {
  try {
    localStorage.removeItem(TRADES_STORAGE);
  } catch {
    /* sem localStorage não há o que limpar */
  }
  if (state.ir.mode === "stored") {
    state.ir.report = null;
    state.ir.mode = null;
  }
  renderedViews.delete("ir");
  state.dados.message = "negociações removidas deste navegador";
  renderData();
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

/* ---------- IA ---------- */

function iaAction(action) {
  const meta = ACTION_META[action] || { label: action, cls: "neutral" };
  return `<span class="ia-action ${meta.cls}">${meta.label}</span>`;
}

function iaReasons(reasons, limit = 99) {
  return (reasons || []).slice(0, limit)
    .map((r) => `<li class="${r.tone || ""}">${esc(r.text)}</li>`).join("");
}

function renderIAChart(d) {
  const el = $("#ia-projection-chart");
  if (!el) return;
  const proj = d.ai?.projection || {};
  const p30card = proj["30"];
  const p90card = proj["90"];
  const p180card = proj["180"];
  const today = d.portfolio?.totals?.value_brl;
  if (!p30card || !p90card || !p180card || today == null) {
    el.innerHTML = `<p class="hint">Sem histórico suficiente para projetar a carteira.</p>`;
    return;
  }

  const draw = () => {
    if (!el.isConnected) return;
    const tc = chartColors();
    iaChart?.dispose();
    iaChart = echarts.init(el);
    const labels = ["Hoje", "1 mês", "3 meses", "6 meses"];
    const p10 = [today, p30card.p10_price, p90card.p10_price, p180card.p10_price];
    const p90 = [today, p30card.p90_price, p90card.p90_price, p180card.p90_price];
    const p50 = [today, p30card.p50_price, p90card.p50_price, p180card.p50_price];
    const band = p90.map((v, i) => v - p10[i]);

    iaChart.setOption({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 8, right: 34, top: 16, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        backgroundColor: tc.tooltip,
        borderColor: tc.border,
        padding: [8, 11],
        textStyle: { color: tc.text, fontSize: 11.5, fontFamily: "inherit" },
        formatter: (points) => {
          const i = points[0].dataIndex;
          const rel = (v) => (i === 0 || !today ? "" : ` <span style="color:${tc.muted}">(${pct((v / today - 1) * 100, 1)})</span>`);
          return `<b>${labels[i]}</b><br/>
            P10 ${brl(p10[i])}${rel(p10[i])}<br/>mediana <b>${brl(p50[i])}</b>${rel(p50[i])}<br/>P90 ${brl(p90[i])}${rel(p90[i])}`;
        },
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: labels,
        axisLine: { lineStyle: { color: `rgba(${tc.tint},.12)` } },
        axisTick: { show: false },
        axisLabel: { color: tc.muted, fontSize: 10.5 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: `rgba(${tc.tint},.06)` } },
        axisLabel: {
          color: tc.muted,
          fontSize: 10.5,
          formatter: (v) => (v >= 1000 ? "R$ " + nf(v / 1000, 0) + "k" : "R$ " + nf(v, 0)),
        },
      },
      series: [
        {
          name: "P10", type: "line", data: p10, stack: "fan",
          symbol: "none", lineStyle: { opacity: 0 }, silent: true,
        },
        {
          name: "P10–P90", type: "line", data: band, stack: "fan",
          symbol: "none", lineStyle: { opacity: 0 },
          areaStyle: { color: `rgba(${tc.accentRgb},.12)` }, silent: true,
        },
        {
          name: "P50", type: "line", data: p50,
          symbol: "circle", symbolSize: 5, smooth: false,
          lineStyle: { width: 2, color: tc.accent },
          itemStyle: { color: tc.accent }, silent: true,
        },
      ],
    });
  };

  if (window.echarts) draw();
  else loadEcharts().then(draw).catch(() => {
    el.innerHTML = `<p class="hint">Não foi possível carregar o gráfico.</p>`;
  });
}

function iaProjectionCard(label, card, today) {
  if (!card) return "";
  const growth = (price) => today ? (price / today - 1) * 100 : null;
  const central = growth(card.p50_price);
  const low = growth(card.p10_price);
  const high = growth(card.p90_price);
  return `<div class="panel ia-projection-card">
    <div class="panel-title"><h2>${label}</h2><span class="hint">faixa histórica</span></div>
    <div class="stat"><div class="label">cenário central</div><b>${money(card.p50_price, "R$")}</b>
      ${central == null ? "" : `<div class="ia-growth ${signCls(central)}">${pct(central, 1)} · ${signedBrl(card.p50_price - today)}</div>`}
    </div>
    <div class="ia-range">
      <span>${money(card.p10_price, "R$")}${low == null ? "" : `<small>${pct(low, 1)}</small>`}</span>
      <i></i>
      <span>${money(card.p90_price, "R$")}${high == null ? "" : `<small>${pct(high, 1)}</small>`}</span>
    </div>
    <div class="hint">80% dos casos entre os extremos · ${nf(card.prob_up, 0)}% de chance de alta</div>
  </div>`;
}

/* Seletor de ativo da leitura completa: mesma busca do seletor de Ativos,
   mas com estado próprio para não interferir na aba Ativos. */

function iaComboOptionHtml(t, d, active) {
  const a = d.assets[t];
  return `<li role="option" id="ia-opt-${t}" aria-selected="${t === state.ia.ticker}"
      class="combo-option${active ? " active" : ""}" data-ia-option="${t}">
    ${logo(t, d)}
    <span class="combo-option-text"><b>${t}</b><small>${esc(a.name)}</small></span>
    <span class="combo-option-meta">
      <span>${money(a.metrics.price, a.currency)}</span>
      <small class="${signCls(a.metrics.day_change)}">${arrow(a.metrics.day_change)} ${pct(a.metrics.day_change, 1)}</small>
    </span>
  </li>`;
}

function iaComboListHtml(d) {
  const groups = assetSearchGroups(d, state.ia.query);
  if (!groups.length) return `<li class="combo-empty">Nenhum ativo encontrado.</li>`;
  let i = 0;
  return groups.map((g) => `
    <li class="combo-group" role="presentation">${g.label}</li>
    ${g.items.map((t) => iaComboOptionHtml(t, d, i++ === state.ia.active)).join("")}
  `).join("");
}

function iaComboOptions() {
  return [...document.querySelectorAll("#ia-asset-list [data-ia-option]")];
}

function openIaCombo(value) {
  const input = $("#ia-asset-search");
  const list = $("#ia-asset-list");
  if (!input || !list) return;
  const text = value ?? state.ia.ticker;
  state.ia.open = true;
  state.ia.query = text === state.ia.ticker ? "" : text;
  state.ia.active = 0;
  input.value = text;
  input.setAttribute("aria-expanded", "true");
  list.hidden = false;
  list.innerHTML = iaComboListHtml(state.data);
  if (value === undefined) input.select();
}

function closeIaCombo() {
  state.ia.open = false;
  const input = $("#ia-asset-search");
  const list = $("#ia-asset-list");
  input?.setAttribute("aria-expanded", "false");
  input?.removeAttribute("aria-activedescendant");
  if (list) list.hidden = true;
  if (input) input.value = state.ia.ticker;
}

function filterIaCombo(value) {
  const list = $("#ia-asset-list");
  if (!list) return;
  state.ia.query = value === state.ia.ticker ? "" : value;
  state.ia.active = 0;
  list.innerHTML = iaComboListHtml(state.data);
}

function moveIaCombo(delta) {
  const opts = iaComboOptions();
  if (!opts.length) return;
  state.ia.active = (state.ia.active + delta + opts.length) % opts.length;
  opts.forEach((el, i) => el.classList.toggle("active", i === state.ia.active));
  const active = opts[state.ia.active];
  active.scrollIntoView({ block: "nearest" });
  $("#ia-asset-search")?.setAttribute("aria-activedescendant", active.id);
}

function chooseIaCombo(ticker) {
  if (!ticker) return;
  state.ia.ticker = ticker;
  closeIaCombo();
  renderIA(state.data);
}

function renderIA(d) {
  const ai = d.ai;
  const disc = $("#ia-disclaimer");
  state.ia.open = false;
  if (!ai) {
    disc.innerHTML = "";
    $("#ia-verdict").innerHTML = `<div class="panel empty">Sem leituras neste data.json. Rode <code>uv run stonks build</code>.</div>`;
    ["#ia-projection", "#ia-actions", "#ia-opportunities", "#ia-deep"].forEach((id) => { $(id).innerHTML = ""; });
    iaChart?.dispose();
    iaChart = null;
    return;
  }
  disc.innerHTML = `<span class="tag">${ai.mode === "llm" ? "IA generativa" : "regras"}</span> ${esc(ai.disclaimer)}`;

  const review = ai.portfolio || {};
  $("#ia-verdict").innerHTML = `
    <div class="panel ia-verdict ${review.tone || ""}">
      <div class="panel-title"><h2>Diagnóstico da carteira</h2><span class="hint">perfil ${esc(state.dados.profile)}</span></div>
      <div class="ia-verdict-head"><span class="ia-dot"></span><b>${esc(review.verdict || "—")}</b></div>
      ${ai.summary ? `<p class="ia-summary">${esc(ai.summary)}</p>` : ""}
      <div class="ia-columns">
        <div><h3 class="pos">A favor</h3><ul>${(review.strengths || []).map((s) => `<li>${esc(s)}</li>`).join("") || `<li class="faint">sem destaques</li>`}</ul></div>
        <div><h3 class="neg">Atenção</h3><ul>${(review.risks || []).map((s) => `<li>${esc(s)}</li>`).join("") || `<li class="faint">nenhum risco relevante</li>`}</ul></div>
      </div>
      ${(review.rebalance || []).length ? `<div class="ia-rebalance">
        <h3>Ajustes sugeridos</h3>
        ${review.rebalance.map((r) => `<div class="ia-rebalance-row">
          <b>${r.ticker}</b>${iaAction(r.action)}
          <span class="hint">${nf(r.from_weight, 1)}% → ${nf(r.to_weight, 1)}%</span>
          <span class="hint">${esc(r.reason)}</span>
        </div>`).join("")}
      </div>` : ""}
    </div>`;

  $("#ia-projection").innerHTML = `
    <div class="panel ia-projection-chart-panel">
      <div class="panel-title">
        <h2>Patrimônio futuro</h2>
        <span class="hint">faixa histórica P10–P90 ${tip("Repete os retornos diários históricos da carteira com os pesos atuais. A área vai do 10º ao 90º percentil; a linha é a mediana.")}</span>
      </div>
      <div id="ia-projection-chart" class="ia-projection-chart" role="img" aria-label="Projeção do patrimônio em 1, 3 e 6 meses"></div>
    </div>` +
    iaProjectionCard("Próximo mês", (ai.projection || {})["30"], d.portfolio?.totals?.value_brl) +
    iaProjectionCard("Próximos 3 meses", (ai.projection || {})["90"], d.portfolio?.totals?.value_brl) +
    iaProjectionCard("Próximos 6 meses", (ai.projection || {})["180"], d.portfolio?.totals?.value_brl);
  renderIAChart(d);

  const held = (d.portfolio?.positions || []).filter((p) => p.class !== "cash" && d.assets[p.ticker]?.signal);
  $("#ia-actions").innerHTML = `
    <div class="panel-title"><h2>Ações por ativo</h2><span class="hint">${held.length} posição(ões)</span></div>
    ${held.length ? `<div class="data-scroll"><table class="data-table ia-table">
      <thead><tr>
        <th>Ativo</th><th>Ação</th><th>Leitura</th>
        <th class="num">Níveis</th>
      </tr></thead>
      <tbody>${held.map((p) => {
        const a = d.assets[p.ticker];
        const sig = a.signal;
        const tr = sig.triggers || {};
        const unit = a.price_unit || "R$";
        const level = (label, value) =>
          `<div><span>${label}</span><b>${value != null ? money(value, unit) : "—"}</b></div>`;
        return `<tr>
          <td>${tickerCell(p.ticker, p.name, p.class, d)}</td>
          <td>${iaAction(sig.action)}<div class="hint">${sig.confidence}% de confiança</div></td>
          <td class="ia-why"><b>${esc(sig.headline)}</b><ul>${iaReasons(sig.reasons, 3)}</ul></td>
          <td class="ia-levels-cell">${level("entrada", tr.entrada)}${level("stop", tr.stop)}${level("alvo", tr.alvo)}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>` : `<div class="empty">Nenhuma posição de risco na carteira.</div>`}`;

  const opps = ai.opportunities || [];
  $("#ia-opportunities").innerHTML = `
    <div class="panel-title"><h2>Oportunidades para esta carteira</h2><span class="hint">scanner ajustado ao perfil</span></div>
    ${opps.length ? `<div class="ia-opps">${opps.map((o) => `
      <button class="ia-opp" data-ia-open="${o.ticker}">
        <div class="ia-opp-head">${tickerCell(o.ticker, o.name, o.class, d)}${iaAction(o.action)}</div>
        <div class="ia-opp-fit"><b>${o.fit_score}</b><span>encaixe</span></div>
        <ul>${(o.reasons || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      </button>`).join("")}</div>` : `<div class="empty">Nenhuma lacuna clara no momento.</div>`}`;

  const tickers = Object.keys(d.assets);
  let ticker = state.ia.ticker;
  if (!ticker || !d.assets[ticker]) {
    const first = held[0]?.ticker;
    ticker = first || tickers[0];
    state.ia.ticker = ticker;
  }
  const a = d.assets[ticker];
  const sig = a?.signal;
  const m = a?.metrics || {};
  const sc = a?.scenarios || {};
  const fund = a?.fundamental_analysis;
  $("#ia-deep").innerHTML = `
    <div class="panel-title">
      <h2>Leitura completa</h2>
      <div class="picker ia-picker" id="ia-asset-picker">
        <div class="combo">
          <input class="combo-input" id="ia-asset-search" type="text" role="combobox"
            aria-autocomplete="list" aria-expanded="false" aria-controls="ia-asset-list"
            aria-label="Ativo da leitura completa" autocomplete="off" spellcheck="false"
            placeholder="Buscar ativo" value="${ticker}">
          <svg class="combo-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="m4 6 4 4 4-4"/>
          </svg>
          <ul class="combo-list" id="ia-asset-list" role="listbox" aria-label="Ativos" hidden></ul>
        </div>
      </div>
    </div>
    ${sig ? `
    <div class="ia-deep-top">
      ${tickerCell(a.ticker, a.name, a.class, d)}
      ${iaAction(sig.action)}<span class="hint">confiança ${sig.confidence}%</span>
    </div>
    <p class="ia-headline">${esc(sig.headline)}</p>
    <div class="ia-levels">
      <div><span>Entrada</span><b>${sig.triggers?.entrada != null ? money(sig.triggers.entrada, a.price_unit) : "—"}</b></div>
      <div><span>Stop</span><b>${sig.triggers?.stop != null ? money(sig.triggers.stop, a.price_unit) : "—"}</b></div>
      <div><span>Alvo</span><b>${sig.triggers?.alvo != null ? money(sig.triggers.alvo, a.price_unit) : "—"}</b></div>
    </div>
    <div class="ia-deep-grid">
      <div><h3>Por que</h3><ul class="ia-reasons">${iaReasons(sig.reasons)}</ul></div>
      <div><h3>Indicadores</h3>
        <div class="ia-metrics">
          <div><span>RSI</span><b>${m.rsi != null ? nf(m.rsi, 1) : "—"}</b></div>
          <div><span>MACD</span><b>${m.macd_hist != null ? nf(m.macd_hist, 3) : "—"}</b></div>
          <div><span>Vol. 30d</span><b>${m.vol30 != null ? nf(m.vol30, 1) + "%" : "—"}</b></div>
          <div><span>z-score</span><b>${m.zscore200 != null ? nf(m.zscore200, 2) : "—"}</b></div>
          <div><span>Máx. 52s</span><b>${m.dd_from_high != null ? nf(m.dd_from_high, 1) + "%" : "—"}</b></div>
          <div><span>SMA200</span><b>${m.sma200 != null ? money(m.sma200, a.price_unit) : "—"}</b></div>
        </div>
        ${sc["90"] ? `<p class="hint">90 dias: ${money(sc["90"].p10_price, a.price_unit)} a ${money(sc["90"].p90_price, a.price_unit)} · ${nf(sc["90"].prob_up, 0)}% de alta</p>` : ""}
      </div>
      <div><h3>Fundamentos</h3>
        ${fund ? `<p>${esc(fund.headline)}</p><ul class="ia-reasons">${(fund.bullets || []).map((b) => `<li class="${b.tone}">${esc(b.text)}</li>`).join("")}</ul>`
          : `<p class="hint">${esc(a.fundamentals_reason || "Sem dados fundamentalistas.")}</p>`}
      </div>
    </div>
    <div class="ia-deep-foot"><a href="${assetHref(ticker)}">Abrir gráfico em Ativos →</a></div>` : ""}`;
}

/* ---------- IR ---------- */

function loadIrPrefs() {
  try {
    const types = JSON.parse(localStorage.getItem(IR_TYPES_STORAGE) || "{}");
    if (types && typeof types === "object" && !Array.isArray(types)) state.ir.types = types;
  } catch {
    /* sem localStorage as escolhas valem só para esta sessão */
  }
  try {
    const losses = JSON.parse(localStorage.getItem(IR_LOSSES_STORAGE) || "{}");
    if (losses && typeof losses === "object") {
      for (const key of ["common", "day", "fii"]) {
        state.ir.losses[key] = Number(losses[key]) || 0;
      }
    }
  } catch {
    /* idem */
  }
}

function saveIrPrefs() {
  try {
    localStorage.setItem(IR_TYPES_STORAGE, JSON.stringify(state.ir.types));
    localStorage.setItem(IR_LOSSES_STORAGE, JSON.stringify(state.ir.losses));
  } catch {
    /* idem */
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      resolve(raw.slice(raw.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("não foi possível ler o arquivo"));
    reader.readAsDataURL(file);
  });
}

function irDate(iso) {
  if (!iso) return "—";
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

function irQty(value) {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? nf(n, 0) : nf(n, 4);
}

function irTotalProfit(month) {
  return month.stock_profit + month.unit_profit + month.etf_profit
    + (month.etf_rf_profit || 0) + month.fii_profit + month.day_profit;
}

function irRates(month) {
  const rates = [];
  if (month.common_base > 0) rates.push("15% comum");
  if (month.fii_base > 0) rates.push("20% FII");
  if (month.day_base > 0) rates.push("20% day trade");
  return rates.join(" · ") || "—";
}

function irStatusTag(month) {
  const map = {
    due: ["warn", "DARF a pagar"],
    accumulated: ["warn", "Acumulado"],
    exempt: ["pos", "Isento"],
    loss: ["warn", "Prejuízo"],
    none: ["dim", "Sem imposto"],
  };
  const [klass, label] = map[month.status] || map.none;
  return `<span class="tag ${klass}">${label}</span>`;
}

async function requestIr(body) {
  const resp = await fetch("/api/ir", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 405) state.ir.available = false;
    throw new Error(out.error || `HTTP ${resp.status}`);
  }
  state.ir.available = true;
  return out;
}

async function postIr() {
  const s = state.ir;
  return requestIr(s.mode === "stored"
    ? { trades: localTrades(), types: s.types, losses: s.losses }
    : { filename: s.filename, data: s.payload, types: s.types, losses: s.losses });
}

async function uploadIr(file) {
  if (!file) return;
  const s = state.ir;
  if (file.size > IR_MAX_BYTES) {
    s.report = null;
    s.error = `Arquivo de ${nf(file.size / 1_000_000, 1)} MB. O limite é 8 MB.`;
    s.busy = false;
    return renderIR();
  }
  s.mode = "file";
  s.filename = file.name;
  s.error = "";
  s.report = null;
  s.openAsset = null;
  s.openMonth = null;
  s.busy = true;
  renderIR();
  try {
    s.payload = await fileToBase64(file);
    s.report = await postIr();
  } catch (err) {
    s.error = err.message || "falha ao importar o arquivo";
    if (!s.available) {
      s.error = "Importação disponível no painel local. Rode uv run stonks serve.";
    }
  } finally {
    s.busy = false;
    renderIR();
  }
}

async function loadStoredIr() {
  const s = state.ir;
  if (!localTrades().length) {
    s.error = "Nenhuma negociação salva. Importe na aba Dados ou envie um arquivo.";
    s.report = null;
    return renderIR();
  }
  s.mode = "stored";
  s.filename = "";
  s.payload = "";
  s.error = "";
  s.report = null;
  s.openAsset = null;
  s.openMonth = null;
  s.busy = true;
  renderIR();
  try {
    s.report = await postIr();
  } catch (err) {
    s.error = err.message || "falha ao apurar as negociações salvas";
  } finally {
    s.busy = false;
    renderIR();
  }
}

async function rerunIr() {
  const s = state.ir;
  const hasSource = s.mode === "stored" ? localTrades().length > 0 : Boolean(s.payload);
  if (!hasSource || s.busy) return;
  s.busy = true;
  s.error = "";
  renderIR();
  try {
    s.report = await postIr();
  } catch (err) {
    s.error = err.message || "falha ao recalcular";
  } finally {
    s.busy = false;
    renderIR();
  }
}

function resetIr() {
  const s = state.ir;
  s.report = null;
  s.mode = null;
  s.filename = "";
  s.payload = "";
  s.error = "";
  s.openAsset = null;
  s.openMonth = null;
  renderIR();
}

const IR_RULES = [
  ["Ações à vista", "20 mil", "Vendas de até R$ 20.000 no mês ficam isentas. Acima disso, 15% sobre o lucro do mês inteiro."],
  ["Units", "15%", "Certificados de depósito de ações: sem isenção de R$ 20 mil e 15% sobre o ganho."],
  ["ETFs e BDRs", "15%", "Sobre o ganho, sem a isenção dos R$ 20 mil."],
  ["ETF de renda fixa", "fonte", "IR retido na fonte (25%, 20% ou 15% conforme o PMRC do fundo). Não entra no DARF 6015."],
  ["FIIs", "20%", "Ganho na venda de cotas de fundos imobiliários. Sem isenção."],
  ["Day trade", "20%", "Compra e venda do mesmo ativo no mesmo dia e corretora. Sem isenção; IRRF de 1% sobre o resultado positivo de cada dia."],
  ["Prejuízo", "compensa", "Perdas compensam lucros futuros da mesma modalidade, sem prazo. Perda em mês isento não compensa."],
  ["DARF 6015", "mensal", "Um DARF por mês, vencendo no último dia útil do mês seguinte. Abaixo de R$ 10, acumula, inclusive para o ano seguinte."],
];

function irRulesHtml() {
  return `<div class="panel ir-rules">
    <div class="panel-title">
      <h2>Como o imposto funciona</h2>
      <span class="hint">regras para pessoa física na B3</span>
    </div>
    <div class="ir-rule-grid">
      ${IR_RULES.map(([title, mark, text]) => `
        <article class="ir-rule">
          <div class="ir-rule-top"><span>${title}</span><b>${mark}</b></div>
          <p>${text}</p>
        </article>`).join("")}
    </div>
  </div>`;
}

function tradeImportPanel({ scope, stored, busy, loaded = false, title, hint, note = "", extra = "" }) {
  const count = stored.length;
  const sources = count
    ? `<div class="ir-source-grid">
        <button class="ir-source" data-trade-stored="${scope}" ${busy ? "disabled" : ""}>
          <span class="ir-source-tag">dados salvos</span>
          <b>Usar dados existentes</b>
          <span>${count} ${count === 1 ? "negociação" : "negociações"} · ${tradeRange(stored)}</span>
        </button>
        <button class="ir-source" data-trade-pick="${scope}" ${busy ? "disabled" : ""}>
          <span class="ir-source-tag">arquivo B3</span>
          <b>Importar arquivo</b>
          <span>.xlsx ou .csv · lido localmente</span>
        </button>
      </div>`
    : `<div class="ir-drop" data-trade-pick="${scope}" role="button" tabindex="0"
        aria-label="Escolher arquivo de negociações da B3">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5"/>
          <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>
        </svg>
        <div>
          <b>Arraste o arquivo aqui</b>
          <span>ou <u>procure no computador</u></span>
        </div>
      </div>`;
  return `<div class="panel ir-upload-panel${loaded ? " is-loaded" : ""}" data-trade-panel="${scope}">
    <div class="panel-title">
      <h2>${title}</h2>
      <span class="hint">${hint}</span>
    </div>
    ${sources}
    <input data-trade-file="${scope}" type="file" accept=".xlsx,.csv,text/csv" hidden>
    <p class="ir-privacy">
      O arquivo é lido pelo seu servidor local (<code>uv run stonks serve</code>).
      Nada é enviado para a internet.${note}
    </p>
    <details class="ir-export">
      <summary>Como exportar da B3</summary>
      <p class="hint ir-export-hint">
        No <a href="https://www.investidor.b3.com.br" target="_blank" rel="noopener">Investidor ↗</a>:
        <b>Extratos e Informativos → Negociação → Exportar</b>.
        A B3 exporta até 12 meses por arquivo; para operações mais antigas, confira os avisos de posição e o preço médio.
        Desdobramentos, grupamentos e bonificações ficam na aba <b>Movimentação</b> e não entram neste cálculo.
      </p>
    </details>
    ${extra}
  </div>`;
}

function irUploadHtml() {
  const s = state.ir;
  const stored = localTrades();
  return tradeImportPanel({
    scope: "ir",
    stored,
    busy: s.busy,
    loaded: Boolean(s.report),
    title: "Importar negociações",
    hint: ".xlsx ou .csv exportado pela B3",
    note: stored.length
      ? " As negociações salvas são atualizadas na aba Dados."
      : " Importe na aba Dados para reaproveitar o histórico aqui.",
    extra: `
    <details class="ir-adjust" ${Object.values(s.losses).some(Boolean) ? "open" : ""}>
      <summary>Ajustes opcionais</summary>
      <div class="ir-adjust-grid">
        <label>Prejuízo anterior — comum
          <input type="number" min="0" step="0.01" inputmode="decimal"
            data-ir-loss="common" value="${esc(s.losses.common)}">
        </label>
        <label>Prejuízo anterior — day trade
          <input type="number" min="0" step="0.01" inputmode="decimal"
            data-ir-loss="day" value="${esc(s.losses.day)}">
        </label>
        <label>Prejuízo anterior — FII
          <input type="number" min="0" step="0.01" inputmode="decimal"
            data-ir-loss="fii" value="${esc(s.losses.fii)}">
        </label>
      </div>
      <p class="hint">Use se o arquivo começa depois de operações antigas. Informe só prejuízos ainda não compensados.</p>
    </details>
    ${s.error ? `<div class="ir-error" role="alert">${esc(s.error)}</div>` : ""}`,
  });
}

function irIntroHtml() {
  if (state.ir.busy) {
    return `<div class="panel ir-loading" role="status" aria-live="polite">
      <span class="ir-spinner" aria-hidden="true"></span>
      <div><b>Lendo e apurando as operações…</b><p>Calculando preço médio, isenções e DARF.</p></div>
    </div>`;
  }
  return `<div class="panel ir-intro">
    <div class="ir-intro-grid">
      <div><span>1</span><b>Exporte</b><p>Baixe até 12 meses de negociações no site da B3.</p></div>
      <div><span>2</span><b>Importe</b><p>Solte o .xlsx ou .csv aqui. O cálculo é local.</p></div>
      <div><span>3</span><b>Confira</b><p>Veja o DARF, o vencimento e detalhe cada ativo.</p></div>
    </div>
  </div>`;
}

function irDarfHtml(report) {
  const s = state.ir;
  const due = report.months.filter((m) => m.darf > 0);
  if (!due.length) {
    const reasons = [];
    if (report.summary.exempt_months) {
      reasons.push(`As vendas de ações ficaram dentro da isenção de R$ 20.000 em ${report.summary.exempt_months} ${report.summary.exempt_months === 1 ? "mês" : "meses"}.`);
    }
    if (report.summary.loss_carry.common > 0 || report.summary.loss_carry.fii > 0 || report.summary.loss_carry.day > 0) {
      reasons.push("Há prejuízo acumulado para compensar nos próximos meses.");
    }
    if (report.summary.darf_carry > 0) {
      reasons.push(`${brl(report.summary.darf_carry)} ficaram acumulados para o próximo mês (mínimo de R$ 10).`);
    }
    if (report.summary.irrf_expired > 0) {
      reasons.push(`${brl(report.summary.irrf_expired)} de IRRF não utilizado no ano foi para a declaração anual.`);
    }
    if (!reasons.length) reasons.push("Não houve imposto apurado nos meses importados.");
    return `<div class="ir-quiet">
      <span class="ir-quiet-mark" aria-hidden="true">✓</span>
      <div><b>Nenhum DARF a pagar neste histórico</b><p>${reasons.join(" ")}</p></div>
    </div>`;
  }
  return `<div class="ir-darf-grid">
    ${due.map((m) => `
      <article class="ir-darf-card">
        <div class="ir-darf-head">
          <span>DARF · ${m.label}</span>
          <span class="tag warn">a pagar</span>
        </div>
        <div class="ir-darf-main">
          <div class="ir-darf-value">${brl(m.darf)}</div>
          <div class="ir-darf-meta">
            <span><em>Base</em> ${brl(m.common_base + m.fii_base + m.day_base)}</span>
            <span><em>Alíquota</em> ${irRates(m)}</span>
            <span><em>Vencimento</em> ${irDate(m.due)}</span>
          </div>
        </div>
        <div class="ir-darf-side">
          ${m.darf_sources.length ? `<div class="ir-darf-sources">
            <span class="ir-darf-sources-label" title="Rateio proporcional ao imposto estimado de cada ativo no mês">Origem</span>
            ${m.darf_sources.map((src) => `
              <span title="Imposto estimado de ${brl(src.tax)} no mês"><b>${src.ticker}</b> ${brl(src.darf)}</span>`).join("")}
          </div>` : ""}
          ${m.darf_carry_in > 0 ? `<p class="hint">Inclui ${brl(m.darf_carry_in)} acumulado de meses anteriores.</p>` : ""}
          ${m.etf_rf_profit ? `<p class="hint">ETF de renda fixa: ${brl(m.etf_rf_profit)} de ganho fora deste DARF (IR na fonte).</p>` : ""}
          <a class="btn primary" href="${report.sicalc}" target="_blank" rel="noopener">
            Gerar no Sicalc ↗
          </a>
          <p class="hint">Código 6015 · período ${m.month.slice(5)}/${m.month.slice(0, 4)}</p>
        </div>
      </article>`).join("")}
  </div>`;
}

function irAssetDetails(asset) {
  if (!asset.trades.length) return `<tr class="ir-expand"><td colspan="9" class="empty">Sem operações detalhadas.</td></tr>`;
  return `<tr class="ir-expand"><td colspan="9">
    <div class="ir-trades">
      <table>
        <thead><tr>
          <th>Data</th><th>Tipo</th><th class="num">Qtd</th><th class="num">Preço</th>
          <th class="num">Total</th><th class="num">PM antes</th><th class="num">Lucro</th><th>Obs.</th>
        </tr></thead>
        <tbody>
          ${asset.trades.map((t) => `
            <tr>
              <td>${irDate(t.date)}</td>
              <td><span class="tag ${t.side === "compra" ? "pos" : "neg"}">${t.side === "compra" ? "Compra" : "Venda"}</span></td>
              <td class="num">${irQty(t.qty)}</td>
              <td class="num">${brl(t.price)}</td>
              <td class="num">${brl(t.total)}</td>
              <td class="num">${t.pm_before ? brl(t.pm_before) : "—"}</td>
              <td class="num ${t.profit == null ? "dim" : signCls(t.profit)}">${t.profit == null ? "—" : signedBrl(t.profit)}</td>
              <td class="faint">${esc(t.note || "")}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
  </td></tr>`;
}

function irAssetsHtml(report) {
  const s = state.ir;
  const rows = report.assets.map((a) => {
    const open = s.openAsset === a.ticker;
    return `<tr class="clickable" data-ir-asset="${a.ticker}" aria-expanded="${open}">
      <td><span class="ticker">${a.ticker}</span>${a.manual_type ? ` <span class="tag">manual</span>` : ""}</td>
      <td>
        <select class="cell ir-type" data-ir-type="${a.ticker}" aria-label="Tipo de ${a.ticker}">
          ${IR_TYPES.map(([key, label]) => `<option value="${key}" ${a.type === key ? "selected" : ""}>${label}</option>`).join("")}
        </select>
      </td>
      <td class="num">${a.buys} / ${a.sells}</td>
      <td class="num">${irQty(a.qty)}</td>
      <td class="num">${a.avg_price ? brl(a.avg_price) : "—"}</td>
      <td class="num">${brl(a.bought)}</td>
      <td class="num">${brl(a.sold)}</td>
      <td class="num ${signCls(a.profit)}">${signedBrl(a.profit)}</td>
      <td class="ir-status">
        ${a.darf > 0 ? `<span class="tag warn" title="${brl(a.darf)} de DARF rateado no período">DARF</span>` : ""}
        ${a.type === "etf_rf" ? `<span class="tag dim" title="IR retido na fonte; fora do DARF 6015">fonte</span>` : ""}
        ${a.complete ? `<span class="tag pos">ok</span>` : `<span class="tag neg">incompleto</span>`}
      </td>
    </tr>${open ? irAssetDetails(a) : ""}`;
  });
  return `<div class="panel ir-assets">
    <div class="panel-title">
      <h2>Ativos negociados</h2>
      <span class="hint">clique na linha para ver as operações · corrija o tipo se precisar</span>
    </div>
    ${table(
      ["<th>Ativo</th>", "<th>Tipo</th>", '<th class="num">Compras / vendas</th>', '<th class="num">Posição</th>',
        '<th class="num">Preço médio</th>', '<th class="num">Comprado</th>', '<th class="num">Vendido</th>',
        '<th class="num">Lucro</th>', "<th>Situação</th>"],
      rows,
    )}
  </div>`;
}

function irMonthDetails(month) {
  const lost = month.loss_used.common + month.loss_used.fii + month.loss_used.day;
  const irrfExpired = month.irrf_expired || 0;
  const darfCarryIn = month.darf_carry_in || 0;
  const etfRfProfit = month.etf_rf_profit || 0;
  return `<tr class="ir-expand"><td colspan="7">
    <div class="ir-memo">
      <div><span>Base comum (ações, unit, ETF, BDR)</span><b>${brl(month.common_base)}</b></div>
      <div><span>Base FII</span><b>${brl(month.fii_base)}</b></div>
      <div><span>Base day trade</span><b>${brl(month.day_base)}</b></div>
      ${etfRfProfit ? `<div><span>ETF de renda fixa (fora do DARF)</span><b>${brl(etfRfProfit)}</b></div>` : ""}
      <div><span>Prejuízo compensado</span><b>${brl(lost)}</b></div>
      <div><span>Imposto apurado</span><b>${brl(month.tax)}</b></div>
      <div><span>IRRF swing</span><b>${brl(month.irrf_swing)}</b></div>
      <div><span>IRRF day trade</span><b>${brl(month.irrf_day)}</b></div>
      <div><span>IRRF utilizado</span><b>${brl(month.irrf_used)}</b></div>
      <div><span>IRRF a compensar</span><b>${brl(month.irrf_carry)}</b></div>
      ${irrfExpired ? `<div><span>IRRF não usado no ano</span><b>${brl(irrfExpired)}</b></div>` : ""}
      ${darfCarryIn ? `<div><span>DARF anterior acumulado</span><b>${brl(darfCarryIn)}</b></div>` : ""}
      <div><span>DARF acumulado</span><b>${brl(month.darf_pending)}</b></div>
      <div><span>Prejuízo a compensar</span><b>${brl(month.loss_carry.common + month.loss_carry.fii + month.loss_carry.day)}</b></div>
    </div>
    <p class="hint ir-memo-note">
      ${month.stock_exempt
        ? "Mês isento: as vendas de ações ficaram em até R$ 20.000, então o lucro de ações não entra na base."
        : "As vendas de ações passaram de R$ 20.000, então o lucro de ações entrou na base comum."}
      ${month.unit_sales || month.unit_profit
        ? " Units não têm isenção: o lucro de units entra na base comum a 15% desde o primeiro real."
        : ""}
      ${etfRfProfit
        ? " ETF de renda fixa é tributado na fonte (25%, 20% ou 15% conforme o PMRC) e fica fora do DARF."
        : ""}
      IRRF e DARF abaixo do mínimo acumulam para o mês seguinte; o IRRF não usado até dezembro vai para a declaração anual.
    </p>
  </td></tr>`;
}

function irMonthsHtml(report) {
  const s = state.ir;
  const rows = report.months.map((m) => {
    const open = s.openMonth === m.month;
    return `<tr class="clickable" data-ir-month="${m.month}" aria-expanded="${open}">
      <td>${m.label}</td>
      <td class="num">${brl(m.sales)}</td>
      <td class="num ${signCls(irTotalProfit(m))}">${signedBrl(irTotalProfit(m))}</td>
      <td>${irStatusTag(m)}</td>
      <td class="num">${brl(m.tax)}</td>
      <td class="num ${m.darf > 0 ? "warn" : "dim"}">${brl(m.darf)}</td>
      <td class="num">${irDate(m.due)}</td>
    </tr>${open ? irMonthDetails(m) : ""}`;
  });
  return `<div class="panel ir-months">
    <div class="panel-title">
      <h2>Apuração por mês</h2>
      <span class="hint">clique na linha para ver a memória de cálculo</span>
    </div>
    ${table(
      ["<th>Mês</th>", '<th class="num">Vendas</th>', '<th class="num">Lucro</th>', "<th>Situação</th>",
        '<th class="num">Imposto</th>', '<th class="num">DARF</th>', '<th class="num">Vencimento</th>'],
      rows,
    )}
  </div>`;
}

function irReportHtml(report) {
  const s = report.summary;
  const opening = s.loss_opening
    ? s.loss_opening.common + s.loss_opening.day + s.loss_opening.fii
    : 0;
  const etfRfProfit = s.etf_rf_profit || 0;
  const irrfExpired = s.irrf_expired || 0;
  const warnings = report.warnings.length
    ? `<div class="panel ir-warnings">
        <div class="panel-title"><h2>Avisos</h2><span class="hint">confira antes de pagar</span></div>
        <ul>${report.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
      </div>`
    : "";
  return `<section class="ir-report" aria-live="polite">
    <div class="ir-filebar">
      <span class="ir-file-chip">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/>
          <path d="M14 3v5h5"/>
        </svg>
        ${esc(report.file.name)}
      </span>
      <span class="ir-filemeta">${report.file.rows} linhas · ${irDate(report.file.first)} a ${irDate(report.file.last)}</span>
      <span class="ir-filebar-actions">
        <button class="btn" data-ir-rerun ${state.ir.busy ? "disabled" : ""}>Recalcular</button>
        <button class="btn" data-ir-reset>Limpar</button>
      </span>
    </div>
    <div class="ir-stats">
      ${statTile("Operações", `${s.operations}`, "", "Compras e vendas lidas do arquivo.")}
      ${statTile("Total comprado", brl(s.bought), "", "Soma de todas as compras, sem custos.")}
      ${statTile("Total vendido", brl(s.sold), "", "Soma de todas as vendas, sem custos.")}
      ${statTile("Lucro realizado", signedBrl(s.profit), signCls(s.profit), "Lucro nas vendas, incluindo day trade e ETF de renda fixa.")}
      ${statTile("DARF estimado", brl(s.darf_total), s.darf_total > 0 ? "warn" : "pos", "Soma dos DARFs que precisam ser pagos.")}
      ${statTile("Prejuízo a compensar", brl(s.loss_carry.common + s.loss_carry.day + s.loss_carry.fii), "dim", "Saldo de prejuízo por modalidade para os próximos meses.")}
    </div>
    ${opening > 0 ? `<p class="hint">Ajuste aplicado: ${brl(opening)} de prejuízo anterior.</p>` : ""}
    ${etfRfProfit ? `<p class="hint">ETF de renda fixa: ${brl(etfRfProfit)} de ganho, tributado na fonte (25%, 20% ou 15% conforme o PMRC) e fora do DARF 6015.</p>` : ""}
    ${irrfExpired ? `<p class="hint">${brl(irrfExpired)} de IRRF não utilizado no ano foi para a declaração anual.</p>` : ""}
    ${irDarfHtml(report)}
    ${irAssetsHtml(report)}
    ${irMonthsHtml(report)}
    ${warnings}
    <p class="ir-disclaimer">
      Estimativa educativa, não substitui a apuração de um contador. O export da B3 não traz
      corretagem, emolumentos nem IRRF retido; o cálculo desconta o IRRF projetado, mas os custos
      não. Day trade é detectado por compra e venda do mesmo ativo no mesmo dia e corretora,
      casando as operações por FIFO. O histórico da B3 cobre até 12 meses por arquivo;
      desdobramentos, grupamentos e bonificações ficam na aba Movimentação e não entram no cálculo.
      Confirme os tipos dos ativos e o prejuízo anterior antes de pagar.
    </p>
  </section>`;
}

function renderIR() {
  const root = $("#ir-root");
  if (!root) return;
  const s = state.ir;
  const loading = s.busy && !s.report;
  root.innerHTML = `
    <div class="ir-head">
      <div>
        <span class="ir-eyebrow">Imposto de renda · B3</span>
        <h1>Comprar e vender ações pode gerar imposto.</h1>
        <p>Importe o histórico da B3 para estimar o DARF, ver o lucro por ativo e entender a isenção de R$ 20 mil.</p>
      </div>
      <span class="tag ${s.report ? "pos" : ""}">${s.report ? "calculado localmente" : "100% local"}</span>
    </div>
    ${irRulesHtml()}
    ${irUploadHtml()}
    ${loading ? irIntroHtml() : ""}
    ${s.report ? irReportHtml(s.report) : (!s.busy ? irIntroHtml() : "")}
  `;
}

function tradeImportAction(ev) {
  const pick = ev.target.closest("[data-trade-pick]");
  if (pick) {
    document.querySelector(`[data-trade-file="${pick.dataset.tradePick}"]`)?.click();
    return true;
  }
  const stored = ev.target.closest("[data-trade-stored]");
  if (stored) {
    if (stored.dataset.tradeStored === "ir") loadStoredIr();
    else applyStoredTrades();
    return true;
  }
  return false;
}

function irAction(ev) {
  if (ev.target.closest("[data-ir-rerun]")) {
    rerunIr();
    return true;
  }
  if (ev.target.closest("[data-ir-reset]")) {
    resetIr();
    return true;
  }
  const asset = ev.target.closest("[data-ir-asset]");
  if (asset && !ev.target.closest("select")) {
    const ticker = asset.dataset.irAsset;
    state.ir.openAsset = state.ir.openAsset === ticker ? null : ticker;
    renderIR();
    return true;
  }
  const month = ev.target.closest("[data-ir-month]");
  if (month) {
    const key = month.dataset.irMonth;
    state.ir.openMonth = state.ir.openMonth === key ? null : key;
    renderIR();
    return true;
  }
  return false;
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

/* Só troca a aba visível. O boot usa isto antes do data.json para mostrar o
   skeleton da tela certa em vez de abrir sempre na home. */
function activateView(view) {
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
}

/* Menu hambúrguer do celular: no desktop as abas ficam sempre à vista. */
function setTabsMenu(open) {
  document.body.classList.toggle("menu-open", open);
  const toggle = $(".tabs-toggle");
  if (!toggle) return;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
}

function closeTabsMenu() {
  if (document.body.classList.contains("menu-open")) setTabsMenu(false);
}

function setView(view) {
  closeTabsMenu();
  activateView(view);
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
    historyChart?.resize();
    binanceChart?.resize();
    iaChart?.resize();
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
    if (state.ia.open && !ev.target.closest("#ia-asset-picker")) closeIaCombo();
    if (!ev.target.closest(".chart-config-wrap")) closeChartConfig();
    if (!ev.target.closest(".top")) closeTabsMenu();

    const tabsToggle = ev.target.closest(".tabs-toggle");
    if (tabsToggle) return setTabsMenu(!document.body.classList.contains("menu-open"));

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

    if (tradeImportAction(ev)) return;
    if (irAction(ev)) return;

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

    const iaOpt = ev.target.closest("[data-ia-option]");
    if (iaOpt) return chooseIaCombo(iaOpt.dataset.iaOption);

    const iaOpen = ev.target.closest("[data-ia-open]");
    if (iaOpen) {
      state.ia.ticker = iaOpen.dataset.iaOpen;
      renderIA(state.data);
      $("#ia-deep")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    const theme = ev.target.closest("#data-theme-panel [data-theme]");
    if (theme) {
      saveLocalTheme(theme.dataset.theme);
      return applyTheme(theme.dataset.theme);
    }

    const profile = ev.target.closest("[data-profile]");
    if (profile) {
      state.dados.profile = profile.dataset.profile;
      state.dados.dirty = true;
      return renderData();
    }

    const llm = ev.target.closest("[data-llm-value]");
    if (llm) {
      state.dados.llm = llm.dataset.llmValue === "1";
      state.dados.dirty = true;
      return renderData();
    }

    const rowRemove = ev.target.closest("[data-row-remove]");
    if (rowRemove) return removeDataRow(Number(rowRemove.dataset.rowRemove));

    if (ev.target.closest("[data-data-save]")) return saveData();
    if (ev.target.closest("[data-data-export]")) return exportData();
    if (ev.target.closest("[data-data-import]")) return $("#data-import")?.click();
    if (ev.target.closest("[data-trades-clear]")) return clearLocalTrades();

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
    if (ev.target.closest("#chart-indicators")) return toggleChartIndicators();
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
    if (ev.target.id === "ia-asset-search" && !state.ia.open) openIaCombo();
  });

  document.addEventListener("input", (ev) => {
    const cell = ev.target.closest("#data-editor [data-field]");
    if (cell) return updateDataCell(cell);
    if (ev.target.id === "asset-search") {
      if (!state.combo.open) openCombo();
      return filterCombo(ev.target.value);
    }
    if (ev.target.id === "ia-asset-search") {
      if (!state.ia.open) return openIaCombo(ev.target.value);
      return filterIaCombo(ev.target.value);
    }
    if (ev.target.id === "scan-q") {
      state.filter.q = ev.target.value;
      const pos = ev.target.selectionStart;
      renderScanner(state.data);
      const input = $("#scan-q");
      input.focus();
      input.setSelectionRange(pos, pos);
    }
    if (ev.target.id === "cfg-scale-sensitivity") {
      return setScaleSensitivity(ev.target.value, false);
    }
  });

  document.addEventListener("change", (ev) => {
    const tradeFile = ev.target.closest("[data-trade-file]");
    if (tradeFile) {
      const file = tradeFile.files?.[0];
      tradeFile.value = "";
      if (file) {
        if (tradeFile.dataset.tradeFile === "ir") uploadIr(file);
        else importTrades(file);
      }
      return;
    }
    const irType = ev.target.closest("[data-ir-type]");
    if (irType) {
      state.ir.types[irType.dataset.irType] = irType.value;
      saveIrPrefs();
      rerunIr();
      return;
    }
    const irLoss = ev.target.closest("[data-ir-loss]");
    if (irLoss) {
      state.ir.losses[irLoss.dataset.irLoss] = Math.max(0, Number(irLoss.value) || 0);
      saveIrPrefs();
      rerunIr();
      return;
    }
    if (ev.target.id === "data-import") {
      const file = ev.target.files?.[0];
      ev.target.value = "";
      if (file) importData(file);
      return;
    }
    const cell = ev.target.closest("#data-editor [data-field]");
    if (cell) return updateDataCell(cell);
    if (ev.target.id === "cfg-avg-price") return setAvgPriceVisible(ev.target.checked);
    if (ev.target.id === "cfg-chart-legend") return setLegendVisible(ev.target.checked);
    if (ev.target.id === "cfg-scale-sensitivity") return setScaleSensitivity(ev.target.value);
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

  document.addEventListener("dragover", (ev) => {
    const zone = ev.target.closest("[data-trade-panel]");
    if (!zone) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "copy";
    zone.classList.add("over");
  });

  document.addEventListener("dragleave", (ev) => {
    const zone = ev.target.closest("[data-trade-panel]");
    if (zone && !zone.contains(ev.relatedTarget)) zone.classList.remove("over");
  });

  document.addEventListener("drop", (ev) => {
    const zone = ev.target.closest("[data-trade-panel]");
    if (!zone) return;
    ev.preventDefault();
    zone.classList.remove("over");
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    if (zone.dataset.tradePanel === "ir") uploadIr(file);
    else importTrades(file);
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 900) closeTabsMenu();
    chartInstance?.resize();
    breakdownChart?.resize();
    historyChart?.resize();
    binanceChart?.resize();
    iaChart?.resize();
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
    // Ctrl + H: linha horizontal azul no preço do cursor (Ctrl, não Cmd).
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "h") {
      const typing = ev.target.closest?.("input, textarea, select, [contenteditable='true']");
      if (!typing && state.view === "ativos" && chartAddHLine) {
        ev.preventDefault();
        chartAddHLine();
        return;
      }
    }
    const pick = ev.target.closest("[data-trade-pick]");
    if (pick && pick.tagName === "DIV" && (ev.key === "Enter" || ev.key === " ")) {
      ev.preventDefault();
      return document.querySelector(`[data-trade-file="${pick.dataset.tradePick}"]`)?.click();
    }
    if (ev.target.id === "ia-asset-search") {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        return moveIaCombo(1);
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        return moveIaCombo(-1);
      }
      if (ev.key === "Enter") {
        ev.preventDefault();
        return chooseIaCombo(iaComboOptions()[state.ia.active]?.dataset.iaOption);
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        return closeIaCombo();
      }
      if (ev.key === "Tab") return closeIaCombo();
    }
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
    if (ev.key === "Escape" && document.body.classList.contains("menu-open")) {
      ev.preventDefault();
      return closeTabsMenu();
    }
    if (ev.key === "Escape" && !$("#chart-config-menu")?.hidden) {
      ev.preventDefault();
      return closeChartConfig();
    }
    if (ev.key === "Escape" && document.body.classList.contains("chart-expanded")) {
      ev.preventDefault();
      return toggleChartExpand(false);
    }
    if (ev.key === "Escape" && chartClearMeasure?.()) {
      ev.preventDefault();
      return undefined;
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
    const map = { 1: "carteira", 2: "binance", 3: "ativos", 4: "scanner", 5: "dados", 6: "ia", 7: "ir" };
    if (map[ev.key]) setView(map[ev.key]);
  });
}

/* ---------- boot ---------- */

/* Troca os blocos de skeleton da tela por um aviso quando o data.json não vem. */
function fillSkeletonError(scope, detail = "") {
  const blocks = [...scope.querySelectorAll("[data-skeleton]")];
  blocks.forEach((el, i) => {
    el.innerHTML = i === 0
      ? `<div class="empty-state">
          <b>Não foi possível carregar os dados</b>
          <p>Rode <code>uv run stonks build</code> e recarregue a página.</p>
          ${detail ? `<p class="faint">${esc(detail)}</p>` : ""}
        </div>`
      : "";
  });
}

function renderView(view) {
  const d = state.data;
  renderedViews.add(view);
  if (view === "home") renderHome(d);
  else if (view === "carteira") {
    renderHero(d);
    renderPositions(d);
    renderPortfolioHistory();
    renderPortScenarios(d);
    renderPortfolioDetail(d);
  } else if (view === "binance") renderBinance(d);
  else if (view === "ativos") renderAsset(d);
  else if (view === "scanner") renderScanner(d);
  else if (view === "ir") renderIR();
  else if (view === "ia") renderIA(d);
  else if (view === "dados") renderData();
}

function renderShell(d) {
  if (!d.assets[state.asset]) state.asset = Object.keys(d.assets)[0];
  renderMeta(d);
  renderView(state.view);
}

function applyPayload(d) {
  state.data = d;
  recordHistory(d);
  renderedViews.clear();
  renderShell(d);
}

/* Espera o primeiro paint (e o navegador ficar ocioso) antes de baixar o
 * data.json na home. Em rotas profundas o fetch começa logo após o paint. */
function waitForIdle() {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    window.addEventListener("pointerdown", done, { once: true, passive: true });
    window.addEventListener("keydown", done, { once: true });
    if ("requestIdleCallback" in window) requestIdleCallback(done, { timeout: 900 });
    else setTimeout(done, 60);
  });
}

async function init() {
  const { view: routeView, asset: routeAsset } = parseRoute();
  // O script inline do index.html já aplicou o tema antes da primeira pintura;
  // aqui só sincronizamos o meta caso o localStorage esteja bloqueado.
  applyTheme(localTheme() || currentTheme(), false);
  // Ativa a aba da URL antes do fetch: o skeleton exibido é o da tela pedida.
  activateView(routeView);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (routeView === "home" && !routeAsset) await waitForIdle();
  try {
    const resp = await fetch("data.json", { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.data = await resp.json();
    state.asset = Object.keys(state.data.assets)[0];
    loadChartPrefs();
    loadIrPrefs();
    applyIndicatorsOpen(state.indicatorsOpen);
    applyChartHeight();
    bindEvents();

    // A carteira salva no navegador pode exigir recálculo no servidor. Espera
    // antes de pintar para não exibir o total de exemplo por um instante.
    const synced = await syncLocalPortfolio();
    if (synced) state.data = synced;
    recordHistory(state.data);
    renderMeta(state.data);
    if (routeAsset && state.data.assets[routeAsset]) state.asset = routeAsset;
    setView(routeView);
    document.body.classList.add("ready");
  } catch (err) {
    document.body.classList.add("ready");
    fillSkeletonError(document.querySelector(".view.active") || document, err.message);
    console.error("falha ao carregar data.json:", err);
  }
}

init();
