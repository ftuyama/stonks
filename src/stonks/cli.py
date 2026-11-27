from __future__ import annotations

import argparse
import json
import os
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from . import build as builder
from . import portfolio
from .config import DATA, WEB, load_env

_BUILD_LOCK = threading.Lock()


def _source(args) -> str:
    load_env()
    return "live" if args.live else os.environ.get("STONKS_SOURCE", "mock")


def _generate(source: str, positions: list[dict] | None = None, persist: bool = True) -> dict:
    with _BUILD_LOCK:
        payload = builder.build(source, positions)
        if persist:
            builder.write(payload)
    return payload


def _build(source: str) -> dict:
    payload = _generate(source)
    totals = payload["portfolio"]["totals"]
    print(f"[{source}] {len(payload['assets'])} ativos · {len(payload['scan'])} no scanner")
    print(f"patrimônio R$ {totals['value_brl']:,.2f} · P&L {totals['pnl_pct']:+.2f}%")
    print(f"-> {WEB / 'data.json'}")
    return payload


def cmd_build(args) -> None:
    _build(_source(args))


def cmd_serve(args) -> None:
    source = _source(args)
    _build(source)
    if args.watch:
        threading.Thread(target=_watch, args=(source,), daemon=True).start()

    handler = partial(_Handler, directory=str(WEB), source=source)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as httpd:
        url = f"http://127.0.0.1:{args.port}/"
        print(f"servindo {url}  (Ctrl+C para parar)")
        if not args.no_open:
            webbrowser.open(url)
        httpd.serve_forever()


def _watch(source: str) -> None:
    seen = {p.name: p.stat().st_mtime for p in DATA.glob("*.csv")}
    while True:
        time.sleep(2)
        current = {p.name: p.stat().st_mtime for p in DATA.glob("*.csv")}
        if current != seen:
            seen = current
            print("mudança em data/*.csv — reconstruindo…")
            _build(source)


class _Handler(SimpleHTTPRequestHandler):
    """Estáticos de web/ + API local para editar a carteira em data/portfolio.csv."""

    def __init__(self, *args, source: str = "mock", **kwargs):
        self.source = source
        super().__init__(*args, **kwargs)

    def do_GET(self):
        if urlparse(self.path).path == "/api/portfolio":
            return self._send_json(200, {
                "rows": portfolio.load_positions(),
                "source": portfolio.source_name(),
                "example": portfolio.load_example(),
            })
        super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path != "/api/portfolio":
            return self._send_json(404, {"error": "rota não encontrada"})
        try:
            body = self._read_json()
            rows = portfolio.normalize(body.get("rows"))
            mode = body.get("mode", "file")
            if mode == "file":
                portfolio.write_positions(rows)
                payload = _generate(self.source)
                print(f"portfolio.csv atualizado · {len(rows)} posições")
            elif mode == "preview":
                payload = _generate(self.source, rows, persist=False)
            else:
                raise ValueError("modo inválido")
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except Exception as exc:  # build pode falhar em fonte externa
            return self._send_json(500, {"error": f"falha ao gerar os dados: {str(exc)[:300]}"})
        self._send_json(200, {
            "rows": rows,
            "source": portfolio.source_name(),
            "payload": payload,
        })

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = 0
        if length <= 0 or length > 1_000_000:
            raise ValueError("corpo da requisição inválido")
        try:
            body = json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            raise ValueError("JSON inválido") from None
        if not isinstance(body, dict):
            raise ValueError("JSON inválido")
        return body

    def _send_json(self, status: int, data: dict) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *_args):
        pass


def main() -> None:
    parser = argparse.ArgumentParser(prog="stonks", description="Painel local de carteira")
    parser.add_argument("--live", action="store_true", help="usa APIs públicas em vez de dados simulados")
    sub = parser.add_subparsers(dest="command", required=True)

    p_build = sub.add_parser("build", help="gera web/data.json")
    p_build.add_argument("--live", action="store_true")
    p_build.set_defaults(func=cmd_build)

    p_serve = sub.add_parser("serve", help="gera e serve o painel")
    p_serve.add_argument("--port", type=int, default=8787)
    p_serve.add_argument("--live", action="store_true")
    p_serve.add_argument("--watch", action="store_true", help="reconstrói ao editar data/*.csv")
    p_serve.add_argument("--no-open", action="store_true")
    p_serve.set_defaults(func=cmd_serve)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
