"""Gera capturas de tela da interface do OpenLlm Wiki usando o harness de pré-visualização.

Uso:
    python scripts/preview/shoot.py [scenario ...]

Requer Playwright (Python) com Chromium instalado. Serve a raiz do projeto em
http://127.0.0.1:4173 e salva as imagens em media/screenshots/.
"""
from __future__ import annotations

import functools
import http.server
import socketserver
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "media" / "screenshots"
PORT = 4173


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        pass


def serve() -> socketserver.TCPServer:
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def launch_browser(p):
    """Prefere Chrome/Edge instalados (evita baixar navegadores); cai para o Chromium do Playwright."""
    import os

    candidates = [
        os.environ.get("OPENLLM_BROWSER"),
        r"C:/Program Files/Google/Chrome/Application/chrome.exe",
        r"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        r"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    ]
    for exe in candidates:
        if exe and Path(exe).is_file():
            return p.chromium.launch(executable_path=exe)
    return p.chromium.launch()


def wait_ready(page, timeout=15000):
    page.wait_for_selector("#app:not([hidden])", timeout=timeout)


def capture(page, scenario: str, name: str, width: int, height: int, after=None, wait_ms: int = 900):
    page.set_viewport_size({"width": width, "height": height})
    url = f"http://127.0.0.1:{PORT}/scripts/preview/preview.html?scenario={scenario}"
    logs: list[str] = []
    errors: list[str] = []
    page.on("console", lambda m: logs.append(f"[{m.type}] {m.text}") if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url, wait_until="domcontentloaded")
    wait_ready(page)
    page.wait_for_timeout(wait_ms)
    if after:
        after(page)
    page.wait_for_timeout(350)
    path = OUT / name
    page.screenshot(path=str(path), full_page=False)
    overflow = page.evaluate(
        "() => ({docW: document.documentElement.scrollWidth, winW: window.innerWidth, bodyW: document.body.scrollWidth})"
    )
    print(f"OK {name} {width}x{height} overflow={overflow}")
    if errors:
        print("  PAGE ERRORS:", errors[:5])
    if logs:
        print("  CONSOLE:", logs[:5])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    requested = sys.argv[1:] or ["smoke"]
    httpd = serve()
    try:
        with sync_playwright() as p:
            browser = launch_browser(p)
            context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1, locale="pt-BR")
            page = context.new_page()
            if "smoke" in requested:
                capture(page, "graph", "smoke-graph-1440.png", 1440, 900, wait_ms=1500)
                capture(page, "wiki", "smoke-wiki-1440.png", 1440, 900)
            else:
                for sc in requested:
                    capture(page, sc, f"smoke-{sc}.png", 1440, 900, wait_ms=1300)
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
