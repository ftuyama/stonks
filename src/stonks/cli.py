from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import build as builder
from . import ir, narrative, portfolio
from .config import DATA, WEB, load_env

_BUILD_LOCK = threading.Lock()
_TICKER = re.compile(r"[A-Z0-9.\-]{1,15}")
_PHASE_LABELS = {
    "iniciando": "iniciando",
    "universo": "lendo o universo",
    "cotações": "baixando cotações",
    "fundamentos": "lendo fundamentos",
    "binance": "lendo a conta Binance",
    "indicadores": "calculando indicadores",
    "scanner": "pontuando o scanner",
    "gravando": "gravando data.json",
}

_LOADING_PAGE = """<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>stonks · preparando os dados</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
         background: #0b0e13; color: #e6e9ef; color-scheme: dark;
         font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .box { display: grid; gap: 14px; justify-items: center; padding: 32px; text-align: center; }
  .ring { width: 42px; height: 42px; border-radius: 50%;
          border: 3px solid #1e2631; border-top-color: #4cc2ff; animation: spin .8s linear infinite; }
  h1 { margin: 0; font-size: 17px; font-weight: 600; }
  p { margin: 0; color: #93a0b4; font-variant-numeric: tabular-nums; }
  .err { color: #ff8a8a; max-width: 46ch; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
<div class="box">
  <div class="ring"></div>
  <h1>Preparando os dados</h1>
  <p id="phase">iniciando…</p>
  <p id="detail"></p>
</div>
<script>
  const phase = document.getElementById("phase");
  const detail = document.getElementById("detail");
  async function poll() {
    try {
      const s = await (await fetch("/api/status", { cache: "no-store" })).json();
      if (s.ready) return location.reload();
      if (s.error) {
        phase.textContent = "Falha ao gerar os dados";
        detail.className = "err";
        detail.textContent = s.error;
        return;
      }
      phase.textContent = s.label;
      detail.textContent = [s.total ? `${s.done}/${s.total}` : "", `${s.elapsed.toFixed(1)} s`]
        .filter(Boolean).join(" · ");
    } catch (_) {}
    setTimeout(poll, 300);
  }
  poll();
</script>
</html>
"""


class _Loader:
    """Spinner de terminal com fase, contador e tempo decorrido.

    Em TTY desenha uma linha animada; com a saída redirecionada imprime uma linha por fase.
    """

    _FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

    def __init__(self, stream=sys.stderr):
        self.stream = stream
        self.tty = stream.isatty()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._phase = "iniciando"
        self._done = 0
        self._total = 0
        self._started = time.monotonic()
        self._last_phase: str | None = None
        self._frame = 0

    def start(self) -> None:
        self._started = time.monotonic()
        if not self.tty:
            return
        self._thread = threading.Thread(target=self._spin, daemon=True)
        self._thread.start()

    def update(self, phase: str, done: int = 0, total: int = 0) -> None:
        if not self.tty:
            if phase != self._last_phase:
                self._last_phase = phase
                print(f"· {_PHASE_LABELS.get(phase, phase)}", file=self.stream, flush=True)
            return
        with self._lock:
            self._phase, self._done, self._total = phase, done, total

    def stop(self, ok: bool = True) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join()
            self._thread = None
        if self.tty:
            self.stream.write("\r\033[2K")
        print(f"{'✓' if ok else '✗'} {self._elapsed()}", file=self.stream, flush=True)

    def _spin(self) -> None:
        while not self._stop.wait(0.1):
            with self._lock:
                phase, done, total = self._phase, self._done, self._total
            label = _PHASE_LABELS.get(phase, phase)
            count = f"  {done}/{total}" if total else ""
            frame = self._FRAMES[self._frame % len(self._FRAMES)]
            self._frame += 1
            line = (
                f"\r\033[2K\033[36m{frame}\033[0m {label}{count}"
                f"  \033[2m{self._elapsed()}\033[0m"
            )
            self.stream.write(line)
            self.stream.flush()

    def _elapsed(self) -> str:
        secs = time.monotonic() - self._started
        return f"{int(secs // 60)}:{secs % 60:04.1f}" if secs >= 60 else f"{secs:.1f}s"


class _Boot:
    """Estado do build inicial: a página responde antes do data.json existir."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ready = False
        self._error: str | None = None
        self._phase = "iniciando"
        self._done = 0
        self._total = 0
        self._started = time.monotonic()

    def update(self, phase: str, done: int = 0, total: int = 0) -> None:
        with self._lock:
            self._phase, self._done, self._total = phase, done, total

    def finish(self) -> None:
        with self._lock:
            self._ready = True

    def fail(self, message: str) -> None:
        with self._lock:
            self._error = message

    @property
    def ready(self) -> bool:
        with self._lock:
            return self._ready

    def snapshot(self) -> dict:
        with self._lock:
            return {
                "ready": self._ready,
                "error": self._error,
                "phase": self._phase,
                "label": _PHASE_LABELS.get(self._phase, self._phase),
                "done": self._done,
                "total": self._total,
                "elapsed": round(time.monotonic() - self._started, 1),
            }


def _source(args) -> str:
    load_env()
    source = "live" if args.live else os.environ.get("STONKS_SOURCE", "mock").strip().lower()
    if source not in {"mock", "live"}:
        raise SystemExit(f"STONKS_SOURCE inválido: {source!r} (use `mock` ou `live`)")
    return source


def _generate(
    source: str,
    positions: list[dict] | None = None,
    persist: bool = True,
    progress=None,
    profile: str = portfolio.DEFAULT_PROFILE,
    use_llm: bool = False,
) -> dict:
    with _BUILD_LOCK:
        payload = builder.build(source, positions, progress, profile=profile, use_llm=use_llm)
        if persist:
            if progress:
                progress("gravando", 0, 0)
            builder.write(payload)
    return payload


def _summary(source: str, payload: dict) -> None:
    totals = payload["portfolio"]["totals"]
    print(f"[{source}] {len(payload['assets'])} ativos · {len(payload['scan'])} no scanner")
    print(f"patrimônio R$ {totals['value_brl']:,.2f} · P&L {totals['pnl_pct']:+.2f}%")
    print(f"-> {WEB / 'data.json'}")


def _generate_tracked(source: str, loader: _Loader, mirror=None, use_llm: bool = False) -> dict:
    def report(phase: str, done: int = 0, total: int = 0) -> None:
        loader.update(phase, done, total)
        if mirror:
            mirror(phase, done, total)

    loader.start()
    try:
        payload = _generate(source, progress=report, use_llm=use_llm)
    except BaseException:
        loader.stop(ok=False)
        raise
    loader.stop(ok=True)
    return payload


def _build(source: str) -> dict:
    payload = _generate(source)
    _summary(source, payload)
    return payload


def cmd_build(args) -> None:
    source = _source(args)
    _summary(source, _generate_tracked(source, _Loader(), use_llm=getattr(args, "llm", False)))


def cmd_serve(args) -> None:
    source = _source(args)
    boot = _Boot()
    handler = partial(_Handler, directory=str(WEB), source=source, boot=boot)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as httpd:
        url = f"http://127.0.0.1:{args.port}/"
        print(f"servindo {url}  (Ctrl+C para parar)")
        threading.Thread(target=_boot_build, args=(source, boot), daemon=True).start()
        if args.watch:
            threading.Thread(target=_watch, args=(source,), daemon=True).start()
        if not args.no_open:
            webbrowser.open(url)
        httpd.serve_forever()


def _boot_build(source: str, boot: _Boot) -> None:
    """Gera os dados em segundo plano: o servidor já responde o loader enquanto isso."""
    try:
        payload = _generate_tracked(source, _Loader(), mirror=boot.update)
    except Exception as exc:
        boot.fail(str(exc)[:300])
        print(f"falha ao gerar os dados: {exc}", file=sys.stderr)
        return
    _summary(source, payload)
    boot.finish()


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
    """Estáticos de web/ + API local que recalcula a carteira editada no navegador."""

    def __init__(self, *args, source: str = "mock", boot: _Boot, **kwargs):
        self.source = source
        self.boot = boot
        super().__init__(*args, **kwargs)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/status":
            return self._send_json(200, self.boot.snapshot())
        if not self.boot.ready:
            if parsed.path in ("/", "/index.html"):
                return self._send_html(200, _LOADING_PAGE)
            return self._send_json(503, {"error": "os dados ainda estão sendo gerados"})
        if parsed.path == "/api/portfolio":
            return self._send_json(200, {
                "rows": portfolio.load_positions(),
                "profile": portfolio.DEFAULT_PROFILE,
                "llm": False,
                "llm_available": narrative.available(),
                "llm_model": narrative.model(),
            })
        if parsed.path == "/api/intraday":
            return self._intraday(parsed)
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/ir":
            return self._post_ir()
        if path != "/api/portfolio":
            return self._send_json(404, {"error": "rota não encontrada"})
        try:
            body = self._read_json()
            rows = portfolio.normalize(body.get("rows"))
            profile = portfolio.normalize_profile(body.get("profile"))
            use_llm = body.get("llm", False)
            if not isinstance(use_llm, bool):
                raise ValueError("llm deve ser booleano")
            payload = _generate(self.source, rows, persist=False, profile=profile, use_llm=use_llm)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except Exception as exc:  # build pode falhar em fonte externa
            return self._send_json(500, {"error": f"falha ao gerar os dados: {str(exc)[:300]}"})
        self._send_json(200, {
            "rows": rows,
            "profile": profile,
            "llm": use_llm,
            "llm_available": narrative.available(),
            "llm_model": narrative.model(),
            "payload": payload,
        })

    def _post_ir(self) -> None:
        try:
            body = self._read_json(limit=12_000_000)
            encoded = body.get("data")
            if not isinstance(encoded, str) or not encoded:
                raise ValueError("arquivo não enviado")
            try:
                content = base64.b64decode(encoded, validate=True)
            except Exception:
                raise ValueError("conteúdo do arquivo inválido") from None
            if len(content) > 8_000_000:
                raise ValueError("arquivo grande demais (limite de 8 MB)")
            types = body.get("types") or {}
            losses = body.get("losses") or {}
            if not isinstance(types, dict) or not isinstance(losses, dict):
                raise ValueError("ajustes inválidos")
            filename = body.get("filename")
            report = ir.analyze(
                content,
                filename if isinstance(filename, str) else "",
                types,
                losses,
            )
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self._send_json(500, {"error": f"falha ao ler o arquivo: {str(exc)[:300]}"})
        self._send_json(200, report)

    def _intraday(self, parsed) -> None:
        ticker = (parse_qs(parsed.query).get("ticker") or [""])[0].upper()
        if not _TICKER.fullmatch(ticker):
            return self._send_json(400, {"error": "ticker inválido"})
        try:
            candles = builder.intraday_series(ticker, self.source)
        except Exception as exc:
            return self._send_json(
                500, {"error": f"falha ao buscar o intraday: {str(exc)[:300]}"}
            )
        self._send_json(200, {"ticker": ticker, "candles": candles})

    def _read_json(self, limit: int = 1_000_000) -> dict:
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = 0
        if length <= 0 or length > limit:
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

    def _send_html(self, status: int, html: str) -> None:
        raw = html.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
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
    sub = parser.add_subparsers(dest="command", required=True)

    p_build = sub.add_parser("build", help="gera web/data.json")
    p_build.add_argument("--live", action="store_true", help="usa APIs públicas em vez de dados simulados")
    p_build.add_argument("--llm", action="store_true", help="usa o LLM para narrar o resumo (modo live)")
    p_build.set_defaults(func=cmd_build)

    p_serve = sub.add_parser("serve", help="gera e serve o painel")
    p_serve.add_argument("--port", type=int, default=8787)
    p_serve.add_argument("--live", action="store_true", help="usa APIs públicas em vez de dados simulados")
    p_serve.add_argument("--watch", action="store_true", help="reconstrói ao editar data/*.csv")
    p_serve.add_argument("--no-open", action="store_true")
    p_serve.set_defaults(func=cmd_serve)
    p_serve.set_defaults(func=cmd_serve)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
