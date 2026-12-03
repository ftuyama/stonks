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
from . import ir, narrative, portfolio, sources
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
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
         background:
           radial-gradient(620px 420px at 50% 38%, rgba(125, 211, 252, .10), transparent 70%),
           #07080b;
         color: #b6c8dd;
         font: 13px/1.6 ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
  body::after {
    content: ""; position: fixed; inset: 0; z-index: 9; pointer-events: none;
    background: repeating-linear-gradient(0deg, rgba(190, 225, 255, .03) 0 1px, transparent 1px 3px);
  }
  .box { width: min(360px, calc(100vw - 64px)); display: grid; gap: 18px; }
  .head { display: grid; gap: 8px; }
  .eyebrow { font-size: 10px; letter-spacing: .32em; color: #7dd3fc;
             text-shadow: 0 0 12px rgba(125, 211, 252, .45); }
  h1 { margin: 0; font-size: 15px; font-weight: 500; letter-spacing: .16em;
       text-transform: uppercase; color: #e8f4ff;
       text-shadow: 0 0 14px rgba(125, 211, 252, .28); }
  .row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
         margin-bottom: 9px; font-size: 11px; letter-spacing: .1em;
         text-transform: uppercase; color: #7f97b2; }
  .phase { display: inline-flex; align-items: center; gap: 6px; }
  .cursor { width: 6px; height: 10px; background: #7dd3fc; animation: blink 1.1s steps(1) infinite; }
  .row .pct { color: #d6ecff; letter-spacing: .04em; }
  .row .pct:not(:empty)::before { content: "["; }
  .row .pct:not(:empty)::after { content: "]"; }
  .blocks { display: flex; gap: 2px; padding: 4px; border: 1px solid #2b4260;
            border-radius: 2px; background: #070c13;
            box-shadow: 0 0 0 3px rgba(125, 211, 252, .04), inset 0 0 20px rgba(56, 189, 248, .08); }
  .blocks i { flex: 1; height: 14px; border-radius: 1px; background: #101a26;
              transition: background .25s ease, box-shadow .25s ease, opacity .25s ease;
              transition-delay: calc(var(--i) * 12ms); }
  .blocks i.on { background: linear-gradient(180deg, #bde9ff, #38bdf8);
                 box-shadow: 0 0 9px rgba(125, 211, 252, .5); }
  .blocks.idle i { background: linear-gradient(180deg, #bde9ff, #38bdf8);
                   opacity: .14; animation: wave 1.5s ease-in-out infinite;
                   animation-delay: calc(var(--i) * 60ms); }
  .blocks.error i.on { background: linear-gradient(180deg, #fecaca, #f87171);
                       box-shadow: 0 0 9px rgba(248, 113, 113, .4); }
  p { margin: 0; min-height: 1.5em; font-size: 11px; letter-spacing: .08em;
      color: #5b7184; }
  p.err { max-width: 46ch; color: #fca5a5; font-size: 12px; }
  @keyframes wave { 0%, 100% { opacity: .14; } 45% { opacity: .9; } }
  @keyframes blink { 50% { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    .blocks i { transition: none; }
    .blocks.idle i { opacity: .5; animation: none; }
    .cursor { animation: none; }
  }
</style>
<div class="box">
  <div class="head">
    <span class="eyebrow">STONKS</span>
    <h1>Preparando os dados</h1>
  </div>
  <div>
    <div class="row">
      <span class="phase"><span id="phase">iniciando…</span><i class="cursor" aria-hidden="true"></i></span>
      <span class="pct" id="pct"></span>
    </div>
    <div class="blocks idle" id="blocks" aria-hidden="true"></div>
  </div>
  <p id="detail"></p>
</div>
<script>
  const phase = document.getElementById("phase");
  const pct = document.getElementById("pct");
  const blocks = document.getElementById("blocks");
  const detail = document.getElementById("detail");
  const TOTAL_BLOCKS = 18;
  blocks.innerHTML = Array.from({ length: TOTAL_BLOCKS }, (_, i) => `<i style="--i:${i}"></i>`).join("");
  const cells = [...blocks.children];
  async function poll() {
    try {
      const s = await (await fetch("/api/status", { cache: "no-store" })).json();
      if (s.ready) return location.reload();
      if (s.error) {
        phase.textContent = "Falha ao gerar os dados";
        pct.textContent = "";
        blocks.classList.remove("idle");
        blocks.classList.add("error");
        cells.forEach((cell) => cell.classList.add("on"));
        detail.className = "err";
        detail.textContent = s.error;
        return;
      }
      phase.textContent = s.label;
      detail.textContent = `${s.elapsed.toFixed(1).replace(".", ",")} s`;
      if (s.total > 0) {
        const ratio = Math.min(s.done / s.total, 1);
        const filled = Math.round(ratio * TOTAL_BLOCKS);
        blocks.classList.remove("idle");
        cells.forEach((cell, i) => cell.classList.toggle("on", i < filled));
        pct.textContent = `${Math.round(ratio * 100)}%`;
      } else {
        blocks.classList.add("idle");
        cells.forEach((cell) => cell.classList.remove("on"));
        pct.textContent = "";
      }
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


class _Binance:
    """Conta Binance fora do build: o boot não espera a API assinada terminar."""

    def __init__(self, source: str) -> None:
        self.source = source
        self._lock = threading.Lock()
        self._account: dict | None = None
        self._error: str | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self.source != "live":
            return
        with self._lock:
            if self._thread is not None:
                return
            self._thread = threading.Thread(target=self._run, daemon=True)
            self._thread.start()

    def _run(self) -> None:
        try:
            account = sources.binance_account(sources.meta("live")["ptax"])
        except Exception as exc:
            with self._lock:
                self._error = str(exc)[:300]
            return
        with self._lock:
            self._account = account

    def snapshot(self) -> dict:
        if self.source != "live":
            return {"status": "ready", "account": sources.binance_offline()}
        with self._lock:
            if self._account is not None:
                return {"status": "ready", "account": self._account}
            if self._error is not None:
                return {"status": "error", "error": self._error}
            return {"status": "loading"}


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
    with_binance: bool = True,
) -> dict:
    with _BUILD_LOCK:
        payload = builder.build(
            source,
            positions,
            progress,
            profile=profile,
            use_llm=use_llm,
            with_binance=with_binance,
        )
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


def _generate_tracked(
    source: str, loader: _Loader, mirror=None, use_llm: bool = False, with_binance: bool = True
) -> dict:
    def report(phase: str, done: int = 0, total: int = 0) -> None:
        loader.update(phase, done, total)
        if mirror:
            mirror(phase, done, total)

    loader.start()
    try:
        payload = _generate(
            source, progress=report, use_llm=use_llm, with_binance=with_binance
        )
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
    binance = _Binance(source)
    handler = partial(_Handler, directory=str(WEB), source=source, boot=boot, binance=binance)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as httpd:
        url = f"http://127.0.0.1:{args.port}/"
        print(f"servindo {url}  (Ctrl+C para parar)")
        threading.Thread(target=_boot_build, args=(source, boot, binance), daemon=True).start()
        if args.watch:
            threading.Thread(target=_watch, args=(source,), daemon=True).start()
        if not args.no_open:
            webbrowser.open(url)
        httpd.serve_forever()


def _boot_build(source: str, boot: _Boot, binance: _Binance) -> None:
    """Gera os dados em segundo plano: o servidor já responde o loader enquanto isso.

    A conta Binance é lida no mesmo instante, fora do build: a aba dela espera só a
    própria API, sem atrasar o restante do painel.
    """
    binance.start()
    try:
        payload = _generate_tracked(source, _Loader(), mirror=boot.update, with_binance=False)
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


def _decode_upload(body: dict) -> tuple[bytes, str]:
    """Decodifica o arquivo enviado em base64 e valida o limite de tamanho."""
    encoded = body.get("data")
    if not isinstance(encoded, str) or not encoded:
        raise ValueError("arquivo não enviado")
    try:
        content = base64.b64decode(encoded, validate=True)
    except Exception:
        raise ValueError("conteúdo do arquivo inválido") from None
    if len(content) > 8_000_000:
        raise ValueError("arquivo grande demais (limite de 8 MB)")
    filename = body.get("filename")
    return content, filename if isinstance(filename, str) else ""


class _Handler(SimpleHTTPRequestHandler):
    """Estáticos de web/ + API local que recalcula a carteira editada no navegador."""

    def __init__(self, *args, source: str = "mock", boot: _Boot, binance: _Binance, **kwargs):
        self.source = source
        self.boot = boot
        self.binance = binance
        super().__init__(*args, **kwargs)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/status":
            return self._send_json(200, self.boot.snapshot())
        if parsed.path == "/api/binance":
            return self._send_json(200, self.binance.snapshot())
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
        if path == "/api/trades":
            return self._post_trades()
        if path != "/api/portfolio":
            return self._send_json(404, {"error": "rota não encontrada"})
        try:
            body = self._read_json()
            rows = portfolio.normalize(body.get("rows"))
            profile = portfolio.normalize_profile(body.get("profile"))
            use_llm = body.get("llm", False)
            if not isinstance(use_llm, bool):
                raise ValueError("llm deve ser booleano")
            payload = _generate(
                self.source,
                rows,
                persist=False,
                profile=profile,
                use_llm=use_llm,
                with_binance=False,
            )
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
            types = body.get("types") or {}
            losses = body.get("losses") or {}
            if not isinstance(types, dict) or not isinstance(losses, dict):
                raise ValueError("ajustes inválidos")
            if "trades" in body:
                report = ir.analyze_trades(body.get("trades"), types, losses)
            else:
                content, filename = _decode_upload(body)
                report = ir.analyze(content, filename, types, losses)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self._send_json(500, {"error": f"falha ao ler as negociações: {str(exc)[:300]}"})
        self._send_json(200, report)

    def _post_trades(self) -> None:
        try:
            content, filename = _decode_upload(self._read_json(limit=12_000_000))
            out = ir.parse_trades(content, filename)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self._send_json(500, {"error": f"falha ao ler o arquivo: {str(exc)[:300]}"})
        self._send_json(200, out)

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
