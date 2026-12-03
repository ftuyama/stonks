"""Apuração estimada de IR sobre negociações da B3.

Lê a exportação de negociações do investidor B3 (.xlsx ou .csv), calcula preço
médio, separa operações comuns, day trade e FIIs e estima o DARF de cada mês.
O arquivo não traz custos (corretagem/emolumentos) nem o IRRF retido, então o
resultado é uma estimativa: o IRRF é projetado pelas alíquotas publicadas.
"""

from __future__ import annotations

import calendar
import csv
import io
import math
import re
import unicodedata
import zipfile
from datetime import date, timedelta
from xml.etree import ElementTree as ET

STOCK_LIMIT = 20_000.0
COMMON_RATE = 0.15
FII_RATE = 0.20
DAY_RATE = 0.20
IRRF_SWING = 0.00005
IRRF_DAY = 0.01
MIN_DARF = 10.0
SICALC_URL = "https://sicalc.receita.fazenda.gov.br/sicalc/principal"
MAX_UNCOMPRESSED = 80_000_000

Month = dict[str, object]

_MONTH_NAMES = [
    "janeiro", "fevereiro", "março", "abril", "maio", "junho",
    "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
]

# Tickers cujo tipo não dá para inferir só pelo sufixo. A lista cobre os casos
# mais comuns; a UI permite corrigir e o relatório avisa quando um ticker
# terminado em 11 não é reconhecido.
_ETFS = {
    "BOVA11", "BOVV11", "SMAL11", "IVVB11", "SPXI11", "XINA11", "NASD11",
    "GOLD11", "QBTC11", "HASH11", "B5P211", "XBOV11", "BRAX11", "DIVO11",
    "FIND11", "MATB11", "PIBB11", "ECOO11", "ISUS11", "QUAL11", "NDX11",
    "BBSD11", "BBOV11", "BOVB11", "BOVC11", "BOVS11", "BOVX11", "DEFI11",
    "EMEG11", "EURP11", "FIXA11", "GOVE11", "IB5M11", "IMAB11", "IRFM11",
    "LFTB11", "NTNS11", "TECK11", "USAL11",
}
_UNITS = {
    "ALUP11", "BIDI11", "BPAC11", "ENGI11", "KLBN11", "SANB11", "SAPR11",
    "TAEE11",
}
_FIXED_INCOME_ETFS = {"B5P211", "FIXA11", "GOVE11", "IB5M11", "IMAB11", "IRFM11", "LFTB11", "NTNS11"}
_BDR = re.compile(r"^[A-Z]{4}3[1-9]$")
# Modalidade de tributação usada no rateio do DARF entre os ativos do mês.
_PROFIT_BUCKET = {
    "fii": "fii", "etf": "etf", "bdr": "etf", "unit": "unit", "etf_rf": "etf_rf",
}

# Feriados bancários nacionais. Carnaval, Sexta Santa e Corpus Christi são
# calculados a partir da Páscoa; 31/12 não tem atendimento bancário.
_HOLIDAYS = {
    (1, 1), (4, 21), (5, 1), (9, 7), (10, 12), (11, 2), (11, 15), (11, 20),
    (12, 25), (12, 31),
}

_HEADER = {
    "date": ("data do negocio", "data"),
    "trade": ("tipo de movimentacao",),
    "market": ("mercado",),
    "broker": ("instituicao", "corretora"),
    "ticker": ("codigo de negociacao", "ativo"),
    "qty": ("quantidade",),
    "price": ("preco", "preco unitario"),
}
_REQUIRED = ("date", "trade", "ticker", "qty", "price")


class IRFileError(ValueError):
    """Arquivo que não dá para ler ou não parece uma exportação da B3."""


def analyze(
    content: bytes,
    filename: str = "",
    types: dict[str, str] | None = None,
    losses: dict[str, float] | None = None,
) -> dict:
    """Devolve o relatório fiscal de uma exportação de negociações da B3."""
    if not content:
        raise IRFileError("o arquivo está vazio")
    trades, warnings, skipped = _parse(content, filename)
    if not trades:
        raise IRFileError("nenhuma negociação encontrada no arquivo")

    name = (filename or "negociações").replace("\\", "/").rsplit("/", 1)[-1][:120]
    report = _build_report(trades, types, losses)
    report["file"] = _file_meta(name, trades, skipped)
    report["warnings"] = warnings + report["warnings"]
    return report


def parse_trades(content: bytes, filename: str = "") -> dict:
    """Lê a exportação e devolve as negociações normalizadas, sem apurar imposto.

    É o que a aba Dados salva no navegador para reaproveitar na apuração do IR.
    """
    if not content:
        raise IRFileError("o arquivo está vazio")
    trades, warnings, skipped = _parse(content, filename)
    if not trades:
        raise IRFileError("nenhuma negociação encontrada no arquivo")
    return {
        "trades": [_trade_dict(trade) for trade in trades],
        "warnings": warnings,
        "skipped": skipped,
    }


def analyze_trades(
    trades: list[dict],
    types: dict[str, str] | None = None,
    losses: dict[str, float] | None = None,
    name: str = "negociações salvas",
) -> dict:
    """Apura o imposto a partir das negociações já normalizadas e salvas."""
    parsed = _json_trades(trades)
    if not parsed:
        raise IRFileError("nenhuma negociação válida")
    report = _build_report(parsed, types, losses)
    report["file"] = _file_meta(name, parsed, 0)
    return report


def _build_report(
    trades: list[dict],
    types: dict[str, str] | None,
    losses: dict[str, float] | None,
) -> dict:
    overrides = {k: v for k, v in (types or {}).items() if v in _TYPE_LABELS}
    report = _calculate(trades, overrides, _opening_losses(losses))
    report["sicalc"] = SICALC_URL
    return report


def _file_meta(name: str, trades: list[dict], skipped: int) -> dict:
    return {
        "name": name,
        "rows": len(trades),
        "buys": sum(1 for t in trades if t["side"] == "compra"),
        "sells": sum(1 for t in trades if t["side"] == "venda"),
        "skipped": skipped,
        "first": trades[0]["date"].isoformat(),
        "last": trades[-1]["date"].isoformat(),
    }


def _trade_dict(trade: dict) -> dict:
    return {
        "date": trade["date"].isoformat(),
        "side": trade["side"],
        "ticker": trade["ticker"],
        "qty": trade["qty"],
        "price": trade["price"],
        "market": trade["market"],
        "broker": trade["broker"],
    }


def _json_trades(raw) -> list[dict]:
    """Valida as negociações vindas do navegador e as ordena por data."""
    if not isinstance(raw, list):
        raise IRFileError("lista de negociações inválida")
    out: list[dict] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise IRFileError(f"negociação {index + 1} inválida")
        when = _parse_date(str(item.get("date") or ""))
        side = _norm(item.get("side"))
        market = str(item.get("market") or "")
        ticker = _parse_ticker(str(item.get("ticker") or ""), market)
        qty = _json_number(item.get("qty"))
        price = _json_number(item.get("price"))
        if (
            when is None
            or side not in ("compra", "venda")
            or not ticker
            or qty is None
            or qty <= 0
            or price is None
            or price < 0
        ):
            raise IRFileError(f"negociação {index + 1} inválida")
        out.append({
            "date": when,
            "side": side,
            "ticker": ticker,
            "qty": qty,
            "price": price,
            "market": market,
            "broker": str(item.get("broker") or "").upper(),
            "index": index,
        })
    out.sort(key=lambda trade: (trade["date"], trade["index"]))
    return out


def _json_number(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


_TYPE_LABELS = {
    "acao": "Ação", "unit": "Unit", "etf": "ETF", "bdr": "BDR", "fii": "FII",
    "etf_rf": "ETF de renda fixa",
}


def _opening_losses(losses: dict[str, float] | None) -> dict[str, float]:
    """Prejuízo acumulado de meses anteriores, por modalidade."""
    raw = losses or {}
    opening: dict[str, float] = {}
    for bucket in ("common", "fii", "day"):
        try:
            opening[bucket] = max(0.0, float(raw.get(bucket, 0) or 0))
        except (TypeError, ValueError):
            opening[bucket] = 0.0
    return opening


def _easter(year: int) -> date:
    """Domingo de Páscoa no calendário gregoriano."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _movable_holidays(year: int) -> set[tuple[int, int]]:
    easter = _easter(year)
    days = (
        easter - timedelta(days=48),  # Carnaval, segunda
        easter - timedelta(days=47),  # Carnaval, terça
        easter - timedelta(days=2),   # Sexta Santa
        easter + timedelta(days=60),  # Corpus Christi
    )
    return {(day.month, day.day) for day in days}


def _is_holiday(day: date) -> bool:
    return (day.month, day.day) in _HOLIDAYS or (day.month, day.day) in _movable_holidays(day.year)


def due_date(year: int, month: int) -> date:
    """Último dia útil do mês seguinte ao fato gerador."""
    if month == 12:
        year, month = year + 1, 1
    else:
        month += 1
    day = date(year, month, calendar.monthrange(year, month)[1])
    while day.weekday() >= 5 or _is_holiday(day):
        day -= timedelta(days=1)
    return day


def classify(ticker: str) -> str:
    """Heurística de tipo; sempre sobrescrevível na interface.

    Unit é certificado de depósito de ações (CDA), não ação: fica fora da isenção
    de R$ 20 mil e por isso tem bucket próprio.
    """
    if ticker in _UNITS:
        return "unit"
    if ticker in _FIXED_INCOME_ETFS:
        return "etf_rf"
    if ticker in _ETFS:
        return "etf"
    if _BDR.match(ticker):
        return "bdr"
    if ticker.endswith("11"):
        return "fii"
    return "acao"


# ---------------------------------------------------------------- leitura


def _parse(content: bytes, filename: str) -> tuple[list[dict], list[str], int]:
    if content[:4] == b"PK\x03\x04":
        table = _xlsx_table(content)
    elif content[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise IRFileError("o formato .xls antigo não é suportado — exporte como .xlsx ou .csv")
    elif (filename or "").lower().endswith((".xlsx", ".xls")):
        raise IRFileError("o arquivo não parece uma planilha .xlsx válida")
    else:
        table = _csv_table(content)

    header, columns = _find_header(table)
    if header is None:
        raise IRFileError("cabeçalho 'Data do Negócio' não encontrado no arquivo")

    trades: list[dict] = []
    warnings: list[str] = []
    unsupported: dict[str, int] = {}
    ignored_markets: dict[str, int] = {}
    skipped = 0
    for index, raw in enumerate(table[header + 1:]):
        cells = [str(cell).strip() for cell in raw]
        if not any(cells):
            continue

        def get(key: str) -> str:
            col = columns.get(key)
            return cells[col] if col is not None and col < len(cells) else ""

        when = _parse_date(get("date"))
        if when is None:
            skipped += 1
            continue
        movement = _norm(get("trade"))
        if movement.startswith("compra"):
            side = "compra"
        elif movement.startswith("venda"):
            side = "venda"
        else:
            unsupported[get("trade") or "?"] = unsupported.get(get("trade") or "?", 0) + 1
            continue
        market = get("market")
        if not _is_spot(market):
            ignored_markets[market or "?"] = ignored_markets.get(market or "?", 0) + 1
            continue
        ticker = _parse_ticker(get("ticker"), market)
        qty = _parse_number(get("qty"))
        price = _parse_number(get("price"))
        if not ticker or qty is None or qty <= 0 or price is None or price < 0:
            skipped += 1
            continue
        trades.append({
            "date": when,
            "side": side,
            "ticker": ticker,
            "qty": qty,
            "price": price,
            "market": market,
            "broker": get("broker").upper(),
            "index": index,
        })

    trades.sort(key=lambda t: (t["date"], t["index"]))
    if unsupported:
        parts = [f"{count}× {label}" for label, count in sorted(unsupported.items(), key=lambda x: -x[1])]
        warnings.append("Movimentações ignoradas (só compra e venda entram): " + ", ".join(parts) + ".")
    if ignored_markets:
        parts = [
            f"{count}× {label}"
            for label, count in sorted(ignored_markets.items(), key=lambda x: -x[1])
        ]
        warnings.append(
            "Negociações de mercados não suportados foram ignoradas "
            "(somente à vista e fracionário): " + ", ".join(parts) + "."
        )
    if skipped:
        warnings.append(f"{skipped} linha(s) sem data, ativo ou quantidade válida foram ignoradas.")
    return trades, warnings, skipped


def _find_header(table: list[list[str]]) -> tuple[int | None, dict[str, int]]:
    for i, row in enumerate(table[:40]):
        normalized = [_norm(cell) for cell in row]
        if "data do negocio" not in normalized and "data" not in normalized:
            continue
        columns: dict[str, int] = {}
        for key, names in _HEADER.items():
            for name in names:
                if name in normalized:
                    columns[key] = normalized.index(name)
                    break
        if all(key in columns for key in _REQUIRED):
            return i, columns
    return None, {}


def _csv_table(content: bytes) -> list[list[str]]:
    text = None
    for encoding in ("utf-8-sig", "latin-1"):
        try:
            text = content.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise IRFileError("não foi possível decodificar o CSV")
    sample = text[:4096]
    delimiter = ";" if sample.count(";") >= sample.count(",") else ","
    return [row for row in csv.reader(io.StringIO(text), delimiter=delimiter)]


def _xlsx_table(content: bytes) -> list[list[str]]:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            names = set(zf.namelist())
            if sum(item.file_size for item in zf.infolist()) > MAX_UNCOMPRESSED:
                raise IRFileError("a planilha descompactada é grande demais")
            shared = _shared_strings(zf) if "xl/sharedStrings.xml" in names else []
            sheets = sorted(n for n in names if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n))
            if not sheets:
                raise IRFileError("a planilha não tem uma aba de dados")
            root = ET.fromstring(zf.read(sheets[0]))
    except (zipfile.BadZipFile, ET.ParseError) as exc:
        raise IRFileError("não foi possível ler a planilha .xlsx") from exc

    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    table: list[list[str]] = []
    for row in root.iter(ns + "row"):
        cells: dict[int, str] = {}
        for cell in row.findall(ns + "c"):
            column = _column_index(cell.get("r", ""))
            if column is None:
                continue
            kind = cell.get("t")
            if kind == "inlineStr":
                value = "".join(node.text or "" for node in cell.iter(ns + "t"))
            else:
                node = cell.find(ns + "v")
                value = node.text if node is not None and node.text is not None else ""
                if kind == "s":
                    try:
                        value = shared[int(value)]
                    except (ValueError, IndexError):
                        value = ""
            cells[column] = value
        if cells:
            width = max(cells) + 1
            table.append([cells.get(i, "") for i in range(width)])
    return table


def _shared_strings(zf: zipfile.ZipFile) -> list[str]:
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    return ["".join(node.text or "" for node in item.iter(ns + "t")) for item in root.findall(ns + "si")]


def _column_index(ref: str) -> int | None:
    letters = re.match(r"[A-Z]+", ref.upper())
    if not letters:
        return None
    value = 0
    for letter in letters.group():
        value = value * 26 + ord(letter) - 64
    return value - 1


def _parse_date(text: str) -> date | None:
    text = text.strip()
    match = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", text)
    if match:
        day, month, year = map(int, match.groups())
        try:
            return date(year, month, day)
        except ValueError:
            return None
    match = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", text)
    if match:
        try:
            return date(*map(int, match.groups()))
        except ValueError:
            return None
    number = _parse_number(text)
    if number is not None and 20_000 <= number <= 80_000:
        return date(1899, 12, 30) + timedelta(days=int(number))
    return None


def _parse_number(text: str) -> float | None:
    value = text.strip().replace("R$", "").replace("\xa0", "").replace(" ", "")
    if not value:
        return None
    if "," in value and "." in value:
        if value.rfind(",") > value.rfind("."):
            value = value.replace(".", "").replace(",", ".")
        else:
            value = value.replace(",", "")
    elif "," in value:
        value = value.replace(",", ".")
    elif value.count(".") > 1:
        value = value.replace(".", "")
    try:
        return float(value)
    except ValueError:
        return None


def _parse_ticker(text: str, market: str) -> str:
    ticker = re.sub(r"[^A-Z0-9]", "", text.upper())
    if not ticker:
        return ""
    if "fracion" in _norm(market) and len(ticker) >= 5 and ticker.endswith("F"):
        ticker = ticker[:-1]
    return ticker


def _is_spot(market: str) -> bool:
    """Aceita à vista e fracionário; vazio por compatibilidade com CSVs antigos."""
    normalized = _norm(market)
    return not normalized or "a vista" in normalized or "fracion" in normalized


def _norm(text: str) -> str:
    plain = unicodedata.normalize("NFKD", str(text).lower())
    return re.sub(r"\s+", " ", "".join(c for c in plain if not unicodedata.combining(c))).strip()


# ---------------------------------------------------------------- cálculo


def _empty_month(key: str) -> Month:
    year, month = map(int, key.split("-"))
    return {
        "month": key,
        "label": f"{_MONTH_NAMES[month - 1]} de {year}",
        "trades": 0,
        "bought": 0.0,
        "sales": 0.0,
        "stock_sales": 0.0,
        "stock_profit": 0.0,
        "unit_sales": 0.0,
        "unit_profit": 0.0,
        "etf_sales": 0.0,
        "etf_profit": 0.0,
        "etf_rf_sales": 0.0,
        "etf_rf_profit": 0.0,
        "fii_sales": 0.0,
        "fii_profit": 0.0,
        "day_sales": 0.0,
        "day_profit": 0.0,
        "stock_exempt": False,
        "common_base": 0.0,
        "fii_base": 0.0,
        "day_base": 0.0,
        "common_tax": 0.0,
        "fii_tax": 0.0,
        "day_tax": 0.0,
        "tax": 0.0,
        "irrf": 0.0,
        "irrf_swing": 0.0,
        "irrf_day": 0.0,
        "irrf_used": 0.0,
        "irrf_carry": 0.0,
        "irrf_expired": 0.0,
        "darf": 0.0,
        "darf_pending": 0.0,
        "darf_carry_in": 0.0,
        "darf_sources": [],
        "loss_used": {"common": 0.0, "fii": 0.0, "day": 0.0},
        "loss_carry": {"common": 0.0, "fii": 0.0, "day": 0.0},
        "due": "",
        "status": "none",
    }


def _profit_buckets() -> dict[str, float]:
    return {"stock": 0.0, "unit": 0.0, "etf": 0.0, "fii": 0.0, "day": 0.0, "etf_rf": 0.0}


def _calculate(
    trades: list[dict],
    overrides: dict[str, str],
    opening: dict[str, float] | None = None,
) -> dict:
    warnings: list[str] = []
    assets: dict[str, dict] = {}
    positions: dict[str, list[float]] = {}
    day_groups: dict[tuple[str, str, str], list[dict]] = {}

    for trade in trades:
        day_groups.setdefault(
            (trade["ticker"], trade["broker"], trade["date"].isoformat()), []
        ).append(trade)

    day_trades: list[dict] = []
    for (ticker, broker, when), items in day_groups.items():
        buys = [item for item in items if item["side"] == "compra"]
        sells = [item for item in items if item["side"] == "venda"]
        if not buys or not sells:
            continue
        kind = overrides.get(ticker) or classify(ticker)
        # FIFO do day trade: a primeira compra casa com a primeira venda do dia
        # (ou a primeira venda com a primeira compra, no caso de short).
        long_lots: list[list] = []
        short_lots: list[list] = []
        for item in items:
            item["day_qty"] = 0.0
            remaining = item["qty"]
            if item["side"] == "compra":
                while remaining > 1e-9 and short_lots:
                    lot = short_lots[0]
                    matched = min(remaining, lot[0])
                    if matched > 1e-9:
                        day_trades.append({
                            "date": when,
                            "ticker": ticker,
                            "broker": broker,
                            "type": kind,
                            "qty": matched,
                            "buy_price": item["price"],
                            "sell_price": lot[1],
                            "profit": matched * (lot[1] - item["price"]),
                        })
                        item["day_qty"] += matched
                        lot[2]["day_qty"] += matched
                        remaining -= matched
                        lot[0] -= matched
                    if lot[0] <= 1e-9:
                        short_lots.pop(0)
                if remaining > 1e-9:
                    long_lots.append([remaining, item["price"], item])
            else:
                while remaining > 1e-9 and long_lots:
                    lot = long_lots[0]
                    matched = min(remaining, lot[0])
                    if matched > 1e-9:
                        day_trades.append({
                            "date": when,
                            "ticker": ticker,
                            "broker": broker,
                            "type": kind,
                            "qty": matched,
                            "buy_price": lot[1],
                            "sell_price": item["price"],
                            "profit": matched * (item["price"] - lot[1]),
                        })
                        item["day_qty"] += matched
                        lot[2]["day_qty"] += matched
                        remaining -= matched
                        lot[0] -= matched
                    if lot[0] <= 1e-9:
                        long_lots.pop(0)
                if remaining > 1e-9:
                    short_lots.append([remaining, item["price"], item])
        for item in items:
            item["swing_qty"] = item["qty"] - item["day_qty"]

    for trade in trades:
        trade.setdefault("swing_qty", trade["qty"])

    months: dict[str, Month] = {}
    # Lucro por mês/ativo separado por modalidade, para ratear o DARF do mês.
    month_assets: dict[str, dict[str, dict[str, float]]] = {}
    for trade in trades:
        key = trade["date"].isoformat()[:7]
        month = months.setdefault(key, _empty_month(key))
        month["trades"] += 1

        ticker = trade["ticker"]
        asset = assets.setdefault(ticker, {
            "ticker": ticker,
            "type": overrides.get(ticker) or classify(ticker),
            "manual_type": ticker in overrides,
            "buys": 0,
            "sells": 0,
            "qty": 0.0,
            "avg_price": 0.0,
            "bought": 0.0,
            "sold": 0.0,
            "profit": 0.0,
            "day_profit": 0.0,
            "darf": 0.0,
            "complete": True,
            "missing_qty": 0.0,
            "trades": [],
            "warnings": [],
        })
        price = trade["price"]
        total = trade["qty"] * price
        swing_qty = trade["swing_qty"]
        position = positions.setdefault(ticker, [0.0, 0.0])
        record = {
            "date": trade["date"].isoformat(),
            "side": trade["side"],
            "qty": _round(trade["qty"], 4),
            "swing_qty": _round(swing_qty, 4),
            "day_qty": _round(trade["qty"] - swing_qty, 4),
            "price": _round(price, 4),
            "total": _round(total),
            "pm_before": _round(position[1], 4),
            "profit": None,
            "note": "",
        }

        if trade["side"] == "compra":
            asset["buys"] += 1
            asset["bought"] += total
            month["bought"] += total
            if swing_qty > 1e-9:
                cost = position[0] * position[1] + swing_qty * price
                position[0] += swing_qty
                position[1] = cost / position[0] if position[0] > 1e-9 else 0.0
        else:
            asset["sells"] += 1
            asset["sold"] += total
            month["sales"] += total
            if swing_qty > 1e-9:
                bucket = asset["type"]
                # O limite de R$ 20 mil e o IRRF usam o valor bruto da venda,
                # independentemente de o arquivo ter o custo da posição.
                sale_value = swing_qty * price
                if bucket == "fii":
                    month["fii_sales"] += sale_value
                elif bucket in ("etf", "bdr"):
                    month["etf_sales"] += sale_value
                elif bucket == "unit":
                    month["unit_sales"] += sale_value
                elif bucket == "etf_rf":
                    month["etf_rf_sales"] += sale_value
                else:
                    month["stock_sales"] += sale_value
                available = position[0]
                used = min(swing_qty, available)
                if used > 1e-9:
                    profit = used * (price - position[1])
                    record["profit"] = _round(profit)
                    record["pm_before"] = _round(position[1], 4)
                    asset["profit"] += profit
                    month_assets.setdefault(key, {}).setdefault(
                        ticker, _profit_buckets()
                    )[_PROFIT_BUCKET.get(bucket, "stock")] += profit
                    if bucket == "fii":
                        month["fii_profit"] += profit
                    elif bucket in ("etf", "bdr"):
                        month["etf_profit"] += profit
                    elif bucket == "unit":
                        month["unit_profit"] += profit
                    elif bucket == "etf_rf":
                        month["etf_rf_profit"] += profit
                    else:
                        month["stock_profit"] += profit
                    position[0] -= used
                    if position[0] <= 1e-9:
                        position[0] = 0.0
                        position[1] = 0.0
                missing = swing_qty - used
                if missing > 1e-6:
                    asset["complete"] = False
                    asset["missing_qty"] += missing
                    record["note"] = "sem posição suficiente no arquivo"
            if trade["qty"] - swing_qty > 1e-6:
                record["note"] = (record["note"] + "; " if record["note"] else "") + "parte casada como day trade"

        asset["trades"].append(record)
        asset["qty"] = _round(position[0], 4)
        asset["avg_price"] = _round(position[1], 4)

    for day in day_trades:
        key = day["date"][:7]
        month = months.setdefault(key, _empty_month(key))
        asset = assets.setdefault(day["ticker"], {
            "ticker": day["ticker"],
            "type": day["type"],
            "manual_type": day["ticker"] in overrides,
            "buys": 0, "sells": 0, "qty": 0.0, "avg_price": 0.0,
            "bought": 0.0, "sold": 0.0, "profit": 0.0, "day_profit": 0.0,
            "darf": 0.0,
            "complete": True, "missing_qty": 0.0, "trades": [], "warnings": [],
        })
        asset["day_profit"] += day["profit"]
        if day["type"] == "etf_rf":
            month["etf_rf_profit"] += day["profit"]
            month["etf_rf_sales"] += day["qty"] * day["sell_price"]
            month_assets.setdefault(key, {}).setdefault(
                day["ticker"], _profit_buckets()
            )["etf_rf"] += day["profit"]
        else:
            month["day_profit"] += day["profit"]
            month["day_sales"] += day["qty"] * day["sell_price"]
            month_assets.setdefault(key, {}).setdefault(
                day["ticker"], _profit_buckets()
            )["day"] += day["profit"]

    # O IRRF de day trade é 1% sobre o resultado positivo de cada dia, e não
    # sobre o líquido do mês. Perdas de um dia não reduzem o IRRF de outro.
    day_daily: dict[tuple[str, str], float] = {}
    for day in day_trades:
        if day["type"] == "etf_rf":
            continue
        daily_key = (day["broker"], day["date"])
        day_daily[daily_key] = day_daily.get(daily_key, 0.0) + day["profit"]
    day_irrf: dict[str, float] = {}
    for (_broker, iso), result in day_daily.items():
        if result > 0:
            month_key = iso[:7]
            day_irrf[month_key] = day_irrf.get(month_key, 0.0) + round(result * IRRF_DAY, 2)

    if day_trades:
        sample = ", ".join(f"{d['ticker']} em {_br_date(d['date'])}" for d in day_trades[:3])
        warnings.append(
            "Day trade detectado por compra e venda do mesmo ativo no mesmo dia "
            f"({sample}{'…' if len(day_trades) > 3 else ''}). Confira se as operações foram casadas."
        )

    for asset in assets.values():
        if not asset["complete"]:
            msg = (
                f"{asset['ticker']}: venda sem posição suficiente no arquivo "
                f"({_qty(asset['missing_qty'])} sem custo). O histórico pode começar depois das compras."
            )
            asset["warnings"].append(msg)
            warnings.append(msg)
        if asset["type"] == "etf_rf":
            warnings.append(
                f"{asset['ticker']} é ETF de renda fixa: o IR é retido na fonte "
                "(25%, 20% ou 15% conforme o PMRC do fundo) e não entra no DARF 6015."
            )

    units = [asset["ticker"] for asset in assets.values() if asset["type"] == "unit"]
    if units:
        warnings.append(
            "Units são certificados de depósito de ações, não ações: sem isenção de "
            f"R$ 20.000 e tributadas a 15% desde o primeiro real ({', '.join(units)})."
        )

    unknown_11 = [
        asset["ticker"] for asset in assets.values()
        if asset["type"] == "fii" and not asset["manual_type"]
        and asset["ticker"] not in _UNITS
        and asset["ticker"] not in _ETFS
        and asset["ticker"] not in _FIXED_INCOME_ETFS
    ]
    if unknown_11:
        sample = ", ".join(unknown_11[:5])
        warnings.append(
            f"{len(unknown_11)} ativo(s) terminados em 11 foram tratados como FII "
            f"({sample}{'…' if len(unknown_11) > 5 else ''}). Se algum for ETF ou unit, "
            "corrija o tipo na tabela."
        )

    loss_carry = dict(opening or {"common": 0.0, "fii": 0.0, "day": 0.0})
    irrf_carry = 0.0
    irrf_expired = 0.0
    carry_year: int | None = None
    previous_key: str | None = None
    darf_carry = 0.0
    for key in sorted(months):
        month = months[key]
        year, number = map(int, key.split("-"))
        # O IRRF só compensa meses do mesmo ano-calendário. Ao virar o ano,
        # o saldo que sobrou vai para a declaração anual, não para o DARF.
        if carry_year is not None and year != carry_year:
            if irrf_carry > 1e-9:
                months[previous_key]["irrf_carry"] = 0.0
                months[previous_key]["irrf_expired"] = _round(irrf_carry)
                irrf_expired += irrf_carry
                irrf_carry = 0.0
        carry_year = year

        month["stock_exempt"] = 0 < month["stock_sales"] <= STOCK_LIMIT + 1e-9
        stock_component = 0.0 if month["stock_exempt"] else month["stock_profit"]
        # Unit não é ação: não tem isenção e não consome o limite de R$ 20 mil,
        # mas o ganho entra na base comum (15%) e compensa prejuízo comum.
        # ETF de renda fixa é tributado na fonte e fica fora desta base.
        common_net = stock_component + month["unit_profit"] + month["etf_profit"]
        fii_net = month["fii_profit"]
        day_net = month["day_profit"]

        common_base, common_used, loss_carry["common"] = _apply_loss(common_net, loss_carry["common"])
        fii_base, fii_used, loss_carry["fii"] = _apply_loss(fii_net, loss_carry["fii"])
        day_base, day_used, loss_carry["day"] = _apply_loss(day_net, loss_carry["day"])

        common_tax = common_base * COMMON_RATE
        fii_tax = fii_base * FII_RATE
        day_tax = day_base * DAY_RATE
        tax = common_tax + fii_tax + day_tax

        swing_sales = (
            month["stock_sales"] + month["unit_sales"]
            + month["etf_sales"] + month["fii_sales"]
        )
        irrf_swing = round(swing_sales * IRRF_SWING, 2)
        if irrf_swing <= 1.0:
            irrf_swing = 0.0
        irrf_day = round(day_irrf.get(key, 0.0), 2)
        month_irrf = irrf_swing + irrf_day
        available = irrf_carry + month_irrf
        irrf_used = min(tax, available)
        tax_after = tax - irrf_used
        irrf_carry = available - irrf_used

        darf_carry_in = darf_carry
        total_darf = tax_after + darf_carry
        if total_darf < MIN_DARF - 1e-9:
            darf = 0.0
            darf_carry = total_darf
        else:
            darf = total_darf
            darf_carry = 0.0

        month.update({
            "common_base": _round(common_base),
            "fii_base": _round(fii_base),
            "day_base": _round(day_base),
            "common_tax": _round(common_tax),
            "fii_tax": _round(fii_tax),
            "day_tax": _round(day_tax),
            "tax": _round(tax),
            "irrf": _round(month_irrf),
            "irrf_swing": _round(irrf_swing),
            "irrf_day": _round(irrf_day),
            "irrf_used": _round(irrf_used),
            "irrf_carry": _round(irrf_carry),
            "darf": _round(darf),
            "darf_pending": _round(darf_carry),
            "darf_carry_in": _round(darf_carry_in),
            "loss_used": {
                "common": _round(common_used),
                "fii": _round(fii_used),
                "day": _round(day_used),
            },
            "loss_carry": {bucket: _round(value) for bucket, value in loss_carry.items()},
            "due": due_date(year, number).isoformat(),
        })
        # DARF rateado pelo imposto estimado de cada ativo no mês, e não pelo
        # lucro bruto: FII a 20% e ações/ETFs a 15% têm pesos diferentes.
        taxed = {}
        for source, buckets in month_assets.get(key, {}).items():
            tax_share = 0.0
            if not month["stock_exempt"]:
                tax_share += buckets["stock"] * COMMON_RATE
            tax_share += buckets["unit"] * COMMON_RATE
            tax_share += buckets["etf"] * COMMON_RATE
            tax_share += buckets["fii"] * FII_RATE
            tax_share += buckets["day"] * DAY_RATE
            if tax_share > 0:
                taxed[source] = tax_share
        total_taxed = sum(taxed.values())
        month["darf_sources"] = []
        if darf > 0 and tax_after > 0 and total_taxed > 0:
            for source, amount in sorted(taxed.items(), key=lambda item: item[1], reverse=True):
                share = tax_after * amount / total_taxed
                month["darf_sources"].append({
                    "ticker": source,
                    "tax": _round(amount),
                    "darf": _round(share),
                })
                assets[source]["darf"] += share
        if darf > 0:
            month["status"] = "due"
        elif tax_after > 0:
            month["status"] = "accumulated"
        elif common_net < 0 or fii_net < 0 or day_net < 0:
            month["status"] = "loss"
        elif month["stock_exempt"]:
            month["status"] = "exempt"
        else:
            month["status"] = "none"
        previous_key = key

    # Se o histórico termina em dezembro, o IRRF que sobrou não tem mais mês
    # do mesmo ano para compensar: vai para a declaração anual.
    if previous_key and previous_key.endswith("-12") and irrf_carry > 1e-9:
        months[previous_key]["irrf_carry"] = 0.0
        months[previous_key]["irrf_expired"] = _round(irrf_carry)
        irrf_expired += irrf_carry
        irrf_carry = 0.0

    for asset in assets.values():
        asset["profit"] = _round(asset["profit"] + asset["day_profit"])
        asset["day_profit"] = _round(asset["day_profit"])
        asset["darf"] = _round(asset["darf"])
        asset["bought"] = _round(asset["bought"])
        asset["sold"] = _round(asset["sold"])
        asset["trades"].sort(key=lambda t: t["date"])

    listed = sorted(months.values(), key=lambda m: m["month"])
    summary = {
        "operations": len(trades),
        "buys": sum(1 for t in trades if t["side"] == "compra"),
        "sells": sum(1 for t in trades if t["side"] == "venda"),
        "bought": _round(sum(t["qty"] * t["price"] for t in trades if t["side"] == "compra")),
        "sold": _round(sum(t["qty"] * t["price"] for t in trades if t["side"] == "venda")),
        "profit": _round(sum(a["profit"] for a in assets.values())),
        "day_profit": _round(sum(d["profit"] for d in day_trades if d["type"] != "etf_rf")),
        "etf_rf_profit": _round(sum(m["etf_rf_profit"] for m in listed)),
        "assets": len(assets),
        "first": trades[0]["date"].isoformat(),
        "last": trades[-1]["date"].isoformat(),
        "darf_total": _round(sum(m["darf"] for m in listed)),
        "tax_total": _round(sum(m["tax"] for m in listed)),
        "loss_carry": {bucket: _round(value) for bucket, value in loss_carry.items()},
        "loss_opening": {bucket: _round(value) for bucket, value in (opening or {}).items()},
        "irrf_carry": _round(irrf_carry),
        "irrf_expired": _round(irrf_expired),
        "darf_carry": _round(darf_carry),
        "due_months": sum(1 for m in listed if m["status"] == "due"),
        "exempt_months": sum(1 for m in listed if m["status"] == "exempt"),
        "loss_months": sum(1 for m in listed if m["status"] == "loss"),
    }
    return {
        "summary": summary,
        "months": listed,
        "assets": sorted(assets.values(), key=lambda a: a["ticker"]),
        "warnings": warnings,
    }


def _apply_loss(net: float, prior: float) -> tuple[float, float, float]:
    if net < 0:
        return 0.0, 0.0, prior - net
    used = min(prior, net)
    return net - used, used, prior - used


def _round(value: float, digits: int = 2) -> float:
    rounded = round(float(value) + 0.0, digits)
    return 0.0 if rounded == 0 else rounded


def _qty(value: float) -> str:
    if abs(value - round(value)) < 1e-6:
        return f"{int(round(value)):,}".replace(",", ".")
    return f"{value:,.4f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _br_date(iso: str) -> str:
    year, month, day = iso.split("-")
    return f"{day}/{month}/{year}"
