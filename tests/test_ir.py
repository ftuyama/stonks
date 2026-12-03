from __future__ import annotations

import zipfile
from datetime import date

import pytest

from stonks import ir

HEADER = (
    "Data do Negócio;Tipo de Movimentação;Mercado;Instituição;"
    "Código de Negociação;Quantidade;Preço;Valor"
)


def export(rows: list[str]) -> bytes:
    return ("\ufeff" + HEADER + "\n" + "\n".join(rows)).encode()


def trade(day: str, side: str, ticker: str, qty: float, price: float, broker: str = "NU") -> str:
    return f"{day};{side};Mercado à Vista;{broker};{ticker};{qty};{price};{qty * price}"


def run(
    rows: list[str],
    types: dict[str, str] | None = None,
    losses: dict[str, float] | None = None,
) -> dict:
    return ir.analyze(export(rows), "negociacao.csv", types, losses)


def month(report: dict, key: str) -> dict:
    return next(item for item in report["months"] if item["month"] == key)


def test_isencao_no_limite_de_20_mil():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 20),
    ])
    february = month(report, "2026-02")
    assert february["stock_sales"] == 20000
    assert february["stock_exempt"] is True
    assert february["stock_profit"] == 10000
    assert february["tax"] == 0
    assert february["darf"] == 0
    assert february["status"] == "exempt"


def test_acima_de_20_mil_tributa_o_mes_inteiro():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 20.001),
    ])
    february = month(report, "2026-02")
    assert february["stock_exempt"] is False
    assert february["common_base"] == pytest.approx(10001)
    assert february["darf"] == pytest.approx(1500.15)
    assert february["due"] == "2026-03-31"
    assert february["darf_sources"] == [
        {"ticker": "B3SA3", "tax": pytest.approx(1500.15), "darf": pytest.approx(1500.15)},
    ]
    assert report["assets"][0]["darf"] == pytest.approx(1500.15)


def test_fii_tem_20_por_cento_sem_isencao():
    report = run([
        trade("02/01/2026", "Compra", "GARE11", 100, 100),
        trade("02/02/2026", "Venda", "GARE11", 100, 110),
    ])
    february = month(report, "2026-02")
    assert february["fii_profit"] == 1000
    assert february["fii_base"] == 1000
    assert february["darf"] == 200
    assert report["assets"][0]["type"] == "fii"


def test_etf_tem_15_por_cento_sem_isencao():
    report = run([
        trade("02/01/2026", "Compra", "IVVB11", 10, 100),
        trade("02/02/2026", "Venda", "IVVB11", 10, 110),
    ])
    february = month(report, "2026-02")
    assert february["etf_profit"] == 100
    assert february["stock_sales"] == 0
    assert february["darf"] == 15
    assert report["assets"][0]["type"] == "etf"


def test_day_trade_20_por_cento_e_fora_da_isencao():
    report = run([
        trade("02/02/2026", "Compra", "B3SA3", 100, 10),
        trade("02/02/2026", "Venda", "B3SA3", 100, 11),
    ])
    february = month(report, "2026-02")
    assert february["day_profit"] == pytest.approx(100)
    assert february["day_base"] == pytest.approx(100)
    assert february["darf"] == pytest.approx(19)
    assert february["irrf"] == pytest.approx(1)
    assert february["stock_sales"] == 0
    assert report["summary"]["day_profit"] == pytest.approx(100)


def test_prejuizo_compensa_lucro_da_mesma_modalidade():
    report = run([
        trade("02/01/2026", "Compra", "IVVB11", 100, 20),
        trade("05/01/2026", "Venda", "IVVB11", 100, 10),
        trade("02/02/2026", "Compra", "IVVB11", 100, 10),
        trade("05/02/2026", "Venda", "IVVB11", 100, 30),
    ])
    january = month(report, "2026-01")
    february = month(report, "2026-02")
    assert january["darf"] == 0
    assert january["loss_carry"]["common"] == 1000
    assert february["loss_used"]["common"] == 1000
    assert february["common_base"] == pytest.approx(1000)
    assert february["darf"] == pytest.approx(150)


def test_perda_isenta_nao_compensa_meses_seguintes():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 100, 10),
        trade("05/01/2026", "Venda", "B3SA3", 100, 9),
        trade("02/02/2026", "Compra", "IVVB11", 100, 10),
        trade("05/02/2026", "Venda", "IVVB11", 100, 20),
    ])
    assert month(report, "2026-01")["status"] == "exempt"
    february = month(report, "2026-02")
    assert february["loss_used"]["common"] == 0
    assert february["common_base"] == pytest.approx(1000)
    assert february["darf"] == pytest.approx(150)


def test_irrf_e_deduzido_do_darf():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 40),
    ])
    february = month(report, "2026-02")
    assert february["tax"] == pytest.approx(4500)
    assert february["irrf"] == pytest.approx(2)
    assert february["irrf_used"] == pytest.approx(2)
    assert february["darf"] == pytest.approx(4498)


def test_darf_abaixo_de_10_acumula():
    report = run([
        trade("02/01/2026", "Compra", "IVVB11", 10, 100),
        trade("05/01/2026", "Venda", "IVVB11", 10, 105),
        trade("02/02/2026", "Compra", "IVVB11", 10, 100),
        trade("05/02/2026", "Venda", "IVVB11", 10, 102),
    ])
    january = month(report, "2026-01")
    february = month(report, "2026-02")
    assert january["darf"] == 0
    assert january["status"] == "accumulated"
    assert january["darf_pending"] == pytest.approx(7.5)
    assert february["darf"] == pytest.approx(10.5)
    assert february["status"] == "due"


def test_vencimento_e_o_ultimo_dia_util_do_mes_seguinte():
    assert ir.due_date(2026, 1) == date(2026, 2, 27)
    assert ir.due_date(2026, 10) == date(2026, 11, 30)
    assert ir.due_date(2026, 11) == date(2026, 12, 30)
    assert ir.due_date(2026, 12) == date(2027, 1, 29)


def test_unit_nao_tem_isencao_e_pode_ser_sobrescrito():
    rows = [
        trade("02/01/2026", "Compra", "BPAC11", 100, 50),
        trade("02/02/2026", "Venda", "BPAC11", 100, 60),
    ]
    automatic = run(rows)
    february = month(automatic, "2026-02")
    assert automatic["assets"][0]["type"] == "unit"
    assert february["unit_profit"] == 1000
    assert february["stock_sales"] == 0
    assert february["stock_exempt"] is False
    assert february["common_base"] == pytest.approx(1000)
    assert february["darf"] == pytest.approx(150)

    manual = run(rows, {"BPAC11": "acao"})
    assert manual["assets"][0]["type"] == "acao"
    assert manual["assets"][0]["manual_type"] is True
    assert month(manual, "2026-02")["darf"] == 0  # isento: 6.000 de vendas


def test_venda_de_unit_nao_consome_o_limite_das_acoes():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/01/2026", "Compra", "TAEE11", 100, 50),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 19),
        trade("02/02/2026", "Venda", "TAEE11", 100, 60),
    ])
    february = month(report, "2026-02")
    assert february["stock_sales"] == 19000
    assert february["stock_exempt"] is True
    assert february["stock_profit"] == 9000
    assert february["unit_sales"] == 6000
    assert february["unit_profit"] == 1000
    assert february["common_base"] == pytest.approx(1000)
    assert february["tax"] == pytest.approx(150)


def test_prejuizo_anterior_reduz_o_darf():
    report = run([
        trade("02/01/2026", "Compra", "IVVB11", 100, 10),
        trade("05/01/2026", "Venda", "IVVB11", 100, 20),
    ], losses={"common": 400})
    january = month(report, "2026-01")
    assert january["loss_used"]["common"] == 400
    assert january["common_base"] == pytest.approx(600)
    assert january["darf"] == pytest.approx(90)
    assert report["summary"]["loss_opening"]["common"] == 400


def test_venda_sem_posicao_gera_aviso_e_nao_inventa_lucro():
    report = run([trade("02/02/2026", "Venda", "B3SA3", 100, 10)])
    asset = report["assets"][0]
    assert asset["complete"] is False
    assert asset["profit"] == 0
    assert any("sem posição" in warning for warning in report["warnings"])


def test_csv_com_titulo_e_decimal_com_virgula():
    content = (
        "\ufeffRelatório de negociações\n\n"
        + HEADER
        + "\n02/01/2026;Compra;Mercado à Vista;NU;IVVB11;10;10,50;105,00"
        + "\n02/02/2026;Venda;Mercado à Vista;NU;IVVB11;10;11,00;110,00"
    ).encode()
    report = ir.analyze(content, "negociacao.csv")
    assert report["file"]["rows"] == 2
    assert report["assets"][0]["trades"][0]["price"] == 10.5
    assert month(report, "2026-02")["etf_profit"] == 5


def test_le_xlsx_exportado_pela_b3(tmp_path):
    sheet = """<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1">
  <c r="A1" t="inlineStr"><is><t>Data do Negócio</t></is></c>
  <c r="B1" t="inlineStr"><is><t>Tipo de Movimentação</t></is></c>
  <c r="C1" t="inlineStr"><is><t>Mercado</t></is></c>
  <c r="D1" t="inlineStr"><is><t>Instituição</t></is></c>
  <c r="E1" t="inlineStr"><is><t>Código de Negociação</t></is></c>
  <c r="F1" t="inlineStr"><is><t>Quantidade</t></is></c>
  <c r="G1" t="inlineStr"><is><t>Preço</t></is></c>
  <c r="H1" t="inlineStr"><is><t>Valor</t></is></c>
</row>
<row r="2">
  <c r="A2" t="inlineStr"><is><t>02/01/2026</t></is></c>
  <c r="B2" t="inlineStr"><is><t>Compra</t></is></c>
  <c r="C2" t="inlineStr"><is><t>Mercado à Vista</t></is></c>
  <c r="D2" t="inlineStr"><is><t>NU</t></is></c>
  <c r="E2" t="inlineStr"><is><t>IVVB11</t></is></c>
  <c r="F2"><v>10</v></c>
  <c r="G2"><v>100</v></c>
</row>
<row r="3">
  <c r="A3" t="inlineStr"><is><t>02/02/2026</t></is></c>
  <c r="B3" t="inlineStr"><is><t>Venda</t></is></c>
  <c r="C3" t="inlineStr"><is><t>Mercado à Vista</t></is></c>
  <c r="D3" t="inlineStr"><is><t>NU</t></is></c>
  <c r="E3" t="inlineStr"><is><t>IVVB11</t></is></c>
  <c r="F3"><v>10</v></c>
  <c r="G3"><v>110</v></c>
</row>
</sheetData></worksheet>"""
    path = tmp_path / "negociacao.xlsx"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/worksheets/sheet1.xml", sheet)
    report = ir.analyze(path.read_bytes(), path.name)
    assert report["file"]["rows"] == 2
    assert month(report, "2026-02")["etf_profit"] == pytest.approx(100)
    assert month(report, "2026-02")["darf"] == pytest.approx(15)


def test_day_trade_usa_fifo_e_preserva_preco_medio():
    report = run([
        trade("02/02/2026", "Compra", "B3SA3", 100, 10),
        trade("02/02/2026", "Compra", "B3SA3", 100, 20),
        trade("02/02/2026", "Venda", "B3SA3", 100, 15),
    ])
    february = month(report, "2026-02")
    asset = report["assets"][0]
    assert february["day_profit"] == pytest.approx(500)
    assert february["day_base"] == pytest.approx(500)
    assert february["darf"] == pytest.approx(95)
    assert asset["qty"] == 100
    assert asset["avg_price"] == 20
    assert report["summary"]["day_profit"] == pytest.approx(500)


def test_irrf_day_trade_e_diario():
    report = run([
        trade("02/02/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 20),
        trade("03/02/2026", "Compra", "B3SA3", 1000, 20),
        trade("03/02/2026", "Venda", "B3SA3", 1000, 11),
    ])
    february = month(report, "2026-02")
    assert february["day_profit"] == pytest.approx(1000)
    assert february["day_tax"] == pytest.approx(200)
    assert february["irrf_day"] == pytest.approx(100)
    assert february["irrf"] == pytest.approx(100)
    assert february["darf"] == pytest.approx(100)


def test_irrf_nao_compensa_ano_calendario():
    report = run([
        trade("02/12/2025", "Compra", "GARE11", 1000, 100),
        trade("03/12/2025", "Venda", "GARE11", 1000, 99),
        trade("02/01/2026", "Compra", "IVVB11", 1000, 10),
        trade("03/01/2026", "Venda", "IVVB11", 1000, 11),
    ])
    december = month(report, "2025-12")
    january = month(report, "2026-01")
    assert december["tax"] == 0
    assert december["irrf"] == pytest.approx(4.95)
    assert december["irrf_carry"] == 0
    assert december["irrf_expired"] == pytest.approx(4.95)
    assert january["irrf_carry"] == 0
    assert january["tax"] == pytest.approx(150)
    assert january["darf"] == pytest.approx(150)
    assert report["summary"]["irrf_expired"] == pytest.approx(4.95)


def test_irrf_nao_usado_em_dezembro_vai_para_a_declaracao():
    report = run([
        trade("02/12/2025", "Compra", "B3SA3", 1000, 100),
        trade("05/12/2025", "Venda", "B3SA3", 1000, 90),
    ])
    december = month(report, "2025-12")
    assert december["tax"] == 0
    assert december["irrf"] == pytest.approx(4.5)
    assert december["irrf_carry"] == 0
    assert december["irrf_expired"] == pytest.approx(4.5)
    assert report["summary"]["irrf_carry"] == 0
    assert report["summary"]["irrf_expired"] == pytest.approx(4.5)


def test_etf_de_renda_fixa_fica_fora_do_darf():
    report = run([
        trade("02/01/2026", "Compra", "B5P211", 100, 100),
        trade("02/02/2026", "Venda", "B5P211", 100, 110),
    ])
    february = month(report, "2026-02")
    asset = report["assets"][0]
    assert asset["type"] == "etf_rf"
    assert asset["profit"] == 1000
    assert february["etf_rf_profit"] == 1000
    assert february["common_base"] == 0
    assert february["tax"] == 0
    assert february["darf"] == 0
    assert report["summary"]["etf_rf_profit"] == 1000
    assert any("renda fixa" in warning for warning in report["warnings"])


def test_vencimento_considera_feriados_moveis_e_31_de_dezembro():
    assert ir.due_date(2029, 11) == date(2029, 12, 28)
    assert ir.due_date(2017, 1) == date(2017, 2, 24)
    assert ir.due_date(2051, 2) == date(2051, 3, 30)


def test_mercado_de_opcoes_e_ignorado():
    report = run([
        "02/01/2026;Compra;Mercado à Vista;NU;B3SA3;100;10;1000",
        "02/01/2026;Compra;Mercado de Opções;NU;PETRG123;100;1;100",
        "02/02/2026;Venda;Mercado à Vista;NU;B3SA3;100;11;1100",
    ])
    assert report["file"]["rows"] == 2
    assert report["assets"][0]["ticker"] == "B3SA3"
    assert any("mercados não suportados" in warning for warning in report["warnings"])


def test_limite_usa_venda_bruta_mesmo_sem_posicao():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 15),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 10),
    ])
    february = month(report, "2026-02")
    assert february["stock_sales"] == 25000
    assert february["stock_exempt"] is False
    assert february["common_base"] == 5000
    assert february["tax"] == 750
    assert any("sem posição" in warning for warning in report["warnings"])


def test_darf_e_rateado_pelo_imposto_de_cada_ativo():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 1000, 10),
        trade("02/01/2026", "Compra", "GARE11", 100, 100),
        trade("02/02/2026", "Venda", "B3SA3", 1000, 20.001),
        trade("02/02/2026", "Venda", "GARE11", 100, 110),
    ])
    february = month(report, "2026-02")
    sources = {item["ticker"]: item for item in february["darf_sources"]}
    assert sources["B3SA3"]["tax"] == pytest.approx(1500.15)
    assert sources["GARE11"]["tax"] == pytest.approx(200)
    assert sources["GARE11"]["darf"] > 199
    assert sources["B3SA3"]["darf"] > 1490


def test_prejuizo_de_fii_nao_fica_escondido_pela_isencao():
    report = run([
        trade("02/01/2026", "Compra", "B3SA3", 100, 10),
        trade("02/02/2026", "Venda", "B3SA3", 100, 20),
        trade("02/01/2026", "Compra", "GARE11", 100, 100),
        trade("02/02/2026", "Venda", "GARE11", 100, 90),
    ])
    february = month(report, "2026-02")
    assert february["stock_exempt"] is True
    assert february["fii_profit"] == -1000
    assert february["status"] == "loss"
    assert february["loss_carry"]["fii"] == 1000


def test_ticker_11_desconhecido_avisa_para_conferir_o_tipo():
    report = run([
        trade("02/01/2026", "Compra", "XYZQ11", 100, 10),
        trade("02/02/2026", "Venda", "XYZQ11", 100, 11),
    ])
    assert report["assets"][0]["type"] == "fii"
    assert any("tratados como FII" in warning for warning in report["warnings"])


def test_negociacoes_normalizadas_reproduzem_o_relatorio():
    rows = [
        trade("02/01/2026", "Compra", "B3SA3", 100, 10),
        trade("02/02/2026", "Venda", "B3SA3", 40, 20),
    ]
    original = run(rows)
    parsed = ir.parse_trades(export(rows), "negociacao.csv")
    assert parsed["trades"][0] == {
        "date": "2026-01-02",
        "side": "compra",
        "ticker": "B3SA3",
        "qty": 100.0,
        "price": 10.0,
        "market": "Mercado à Vista",
        "broker": "NU",
    }
    report = ir.analyze_trades(parsed["trades"])
    assert report["summary"] == original["summary"]
    assert report["assets"][0]["qty"] == 60.0
    assert report["assets"][0]["avg_price"] == 10.0


def test_negociacoes_salvas_mantem_preco_medio_da_posicao():
    trades = [
        {"date": "2026-01-02", "side": "compra", "ticker": "B3SA3", "qty": 100, "price": 10},
        {"date": "2026-02-02", "side": "compra", "ticker": "B3SA3", "qty": 100, "price": 20},
    ]
    report = ir.analyze_trades(trades)
    asset = report["assets"][0]
    assert asset["qty"] == 200.0
    assert asset["avg_price"] == 15.0


def test_negociacoes_salvas_invalidas_sao_recusadas():
    with pytest.raises(ir.IRFileError):
        ir.analyze_trades([
            {"date": "2026-01-02", "side": "compra", "ticker": "", "qty": 1, "price": 1},
        ])
