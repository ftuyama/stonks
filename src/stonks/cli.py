from __future__ import annotations

import argparse
import os
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from . import build as builder
from .config import DATA, WEB, load_env


def _source(args) -> str:
    load_env()
    return "live" if args.live else os.environ.get("STONKS_SOURCE", "mock")


def _build(source: str) -> dict:
    payload = builder.build(source)
    builder.write(payload)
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

    handler = partial(_QuietHandler, directory=str(WEB))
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


class _QuietHandler(SimpleHTTPRequestHandler):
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
