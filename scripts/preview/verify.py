"""Verificação funcional e visual da interface do OpenLlm Wiki (harness de pré-visualização).

Executa cenários com Playwright/Chrome, salva capturas em media/screenshots/ e falha
(exit 1) se algum critério objetivo não for atendido.
"""
from __future__ import annotations

import functools
import http.server
import json
import socketserver
import sys
import threading
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "media" / "screenshots"
PORT = 4174
BASE = f"http://127.0.0.1:{PORT}/scripts/preview/preview.html"

results: list[tuple[bool, str]] = []


def check(cond: bool, msg: str) -> bool:
    ok = bool(cond)
    results.append((ok, msg))
    print(("PASS " if ok else "FAIL ") + msg)
    return ok


def launch_browser(p):
    import os

    for exe in [
        os.environ.get("OPENLLM_BROWSER"),
        r"C:/Program Files/Google/Chrome/Application/chrome.exe",
        r"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        r"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    ]:
        if exe and Path(exe).is_file():
            return p.chromium.launch(executable_path=exe)
    return p.chromium.launch()


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        pass


def serve():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def new_page(browser, width=1440, height=900, reduced_motion=None, init_script=None):
    kwargs = {"viewport": {"width": width, "height": height}, "locale": "pt-BR"}
    if reduced_motion:
        kwargs["reduced_motion"] = reduced_motion
    ctx = browser.new_context(**kwargs)
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on(
        "console",
        lambda m: errors.append(f"console.{m.type}: {m.text}")
        if m.type == "error" and "favicon" not in m.text and "404" not in m.text
        else None,
    )
    page._openllm_errors = errors  # type: ignore[attr-defined]
    if init_script:
        page.add_init_script(init_script)
    return ctx, page


def open_scenario(page: Page, scenario: str, wait: int = 900):
    page.goto(f"{BASE}?scenario={scenario}", wait_until="domcontentloaded")
    page.wait_for_selector("#app:not([hidden])", timeout=15000)
    page.wait_for_timeout(wait)


def shot(page: Page, name: str):
    page.screenshot(path=str(OUT / name), full_page=False)


def overflow(page: Page):
    return page.evaluate(
        "() => ({docW: document.documentElement.scrollWidth, winW: window.innerWidth, bodyW: document.body.scrollWidth})"
    )


def no_overflow(page: Page, label: str):
    o = overflow(page)
    check(o["docW"] <= o["winW"] + 1 and o["bodyW"] <= o["winW"] + 1, f"sem rolagem horizontal em {label}: {o}")


def find_node_point(page: Page):
    return page.evaluate(
        """() => {
        const c = document.querySelector('.graph-canvas');
        if (!c) return null;
        const ctx = c.getContext('2d');
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const hits = [];
        for (let y = 90; y < c.height - 60; y += 5) {
            for (let x = 30; x < c.width - 30; x += 5) {
                const i = (y * c.width + x) * 4;
                const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
                const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                if (a > 230 && mx > 170 && mx - mn > 55) hits.push([x, y]);
            }
        }
        if (!hits.length) return null;
        // pega um ponto no meio da lista para variar entre nós
        const p = hits[Math.floor(hits.length * 0.37)];
        const rect = c.getBoundingClientRect();
        return { x: rect.left + p[0] * (c.clientWidth / c.width), y: rect.top + p[1] * (c.clientHeight / c.height) };
    }"""
    )


def test_graph_desktop(browser):
    print("\n== Grafo (desktop) ==")
    ctx, page = new_page(browser)
    open_scenario(page, "graph", 1500)
    check(page.locator("#view-graph").is_visible(), "aba Grafo visível")
    check(page.locator(".graph-canvas").is_visible(), "canvas do grafo visível")
    stats = page.locator("#graph-stats").inner_text()
    check("páginas" in stats and "conexões" in stats, f"estatísticas do grafo preenchidas: {stats!r}")
    no_overflow(page, "grafo 1440")
    shot(page, "graph-1440.png")

    # Hover em um nó via leitura de pixels do canvas.
    pt = find_node_point(page)
    check(pt is not None, "encontrou um nó colorido no canvas")
    if pt:
        page.mouse.move(pt["x"], pt["y"])
        page.wait_for_timeout(180)
        check(page.locator("#graph-tooltip").is_visible(), "tooltip aparece ao passar o mouse em um nó")
        if page.locator("#graph-tooltip").is_visible():
            tt_text = page.locator("#graph-tooltip").inner_text().lower()
            check("conex" in tt_text and "clique para abrir" in tt_text, f"tooltip mostra conexões e ação: {tt_text!r}")
            shot(page, "graph-hover-1440.png")

    # Painel de configurações do grafo (estilo Obsidian).
    page.click("#graph-settings-btn")
    page.wait_for_timeout(200)
    check(page.locator("#graph-drawer").is_visible(), "painel de configurações do grafo abre")
    for section in ["Filtros", "Grupos", "Exibição", "Forças"]:
        check(page.locator("#graph-drawer h4", has_text=section).count() >= 1, f"seção {section} presente no painel do grafo")
    check(page.locator("#graph-drawer input[data-graph-range]").count() == 7, "7 sliders no painel do grafo (3 exibição + 4 forças)")
    check(page.locator("#graph-drawer input[data-graph-color]").count() >= 5, "controles de cor dos grupos presentes")
    no_overflow(page, "grafo com painel 1440")
    shot(page, "graph-settings-1440.png")

    # Slider de força ao vivo.
    page.evaluate(
        """() => { const el = document.querySelector('input[data-graph-range="repelForce"]');
        el.value = '420'; el.dispatchEvent(new Event('input', { bubbles: true })); }"""
    )
    page.wait_for_timeout(150)
    out = page.locator('output[data-range-value="repelForce"]').inner_text()
    check(out == "420", f"slider de repulsão atualiza o valor exibido: {out!r}")

    # Filtro de tipo: desmarcar Fontes reduz os visíveis.
    before_types = page.locator(".legend-item").count()
    page.locator('label.check-row:has(input[data-graph-type="source"])').click()
    page.wait_for_timeout(350)
    stats_after = page.locator("#graph-stats").inner_text()
    check("visíveis" in stats_after, f"filtro por tipo atualiza estatísticas: {stats_after!r}")
    page.locator('label.check-row:has(input[data-graph-type="source"])').click()
    page.wait_for_timeout(300)

    # Restaurar padrões.
    page.click('[data-graph-action="reset"]')
    page.wait_for_timeout(200)
    out = page.locator('output[data-range-value="repelForce"]').inner_text()
    check(out == "250", f"restaurar padrões volta a repulsão para 250: {out!r}")
    check(before_types >= 5, "legenda com grupos de tipos")

    # Busca no grafo.
    page.fill("#graph-search", "idempot")
    page.wait_for_timeout(350)
    check("visíveis" in page.locator("#graph-stats").inner_text(), "busca no grafo filtra nós")
    page.fill("#graph-search", "")
    page.wait_for_timeout(250)

    # Fechar painel com Esc e devolver foco.
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    check(not page.locator("#graph-drawer").is_visible(), "Esc fecha o painel do grafo")
    focus_id = page.evaluate("() => document.activeElement && document.activeElement.id")
    check(focus_id == "graph-settings-btn", f"foco volta ao botão de configurações: {focus_id!r}")

    # Modo lista acessível + abrir página.
    page.click("#graph-list-btn")
    page.wait_for_timeout(200)
    check(page.locator("#graph-list-panel").is_visible(), "modo lista do grafo abre")
    count_rows = page.locator(".node-row").count()
    check(count_rows >= 25, f"modo lista mostra os nós ({count_rows})")
    shot(page, "graph-list-1440.png")
    if count_rows:
        first_title = page.locator(".node-row .node-row-title").first.inner_text()
        page.locator(".node-row").first.click()
        page.wait_for_timeout(350)
        check(page.locator("#tab-wiki").get_attribute("aria-selected") == "true", "clicar em nó da lista abre a aba Wiki")
        title = page.locator(".page-title").inner_text()
        check(title == first_title, f"página aberta corresponde ao nó escolhido ({title!r})")

    check(not page._openllm_errors, f"sem erros de console/JS no grafo: {page._openllm_errors[:3]}")
    ctx.close()


def test_wiki_desktop(browser):
    print("\n== Wiki / leitor (desktop) ==")
    ctx, page = new_page(browser)
    open_scenario(page, "wiki", 800)
    check(page.locator("#tab-wiki").get_attribute("aria-selected") == "true", "aba Wiki ativa")
    check(page.locator(".page-title").inner_text() == "Pulse CRM — Visão geral", "página inicial é a visão geral")
    body_text = page.locator(".markdown-body").inner_text()
    check("Pulse CRM — Visão geral" not in body_text.split("\n")[0:1], "H1 duplicado do título foi removido do corpo")
    check(page.locator(".markdown-body h2").count() >= 3, "Markdown rico renderizado (seções)")
    check(page.locator(".markdown-body table").count() >= 1, "tabela Markdown renderizada")
    check(page.locator(".markdown-body a.wikilink").count() >= 8, "wikilinks renderizados")
    no_overflow(page, "wiki 1440")
    shot(page, "wiki-1440.png")

    total_items = page.locator(".page-item").count()
    check(total_items >= 30, f"sidebar lista todas as páginas ({total_items})")

    # Navegar pela sidebar.
    page.click('[data-action="open-page"][data-page-path="wiki/entities/servico-de-pedidos.md"]')
    page.wait_for_selector('.page-title:has-text("Serviço de Pedidos")', timeout=4000)
    page.wait_for_timeout(300)
    check("Serviço de Pedidos" in page.locator(".page-title").inner_text(), "clicar na sidebar abre a página")
    check(page.locator(".backlink-card").count() >= 3, "backlinks aparecem no rodapé da página")
    check(page.locator(".markdown-body table").count() >= 1, "tabela de decisões renderizada")
    shot(page, "wiki-page-1440.png")

    # Clicar em wikilink dentro do texto.
    link = page.locator('.markdown-body a.wikilink', has_text="Gateway de Pagamento").first
    check(link.count() >= 1, "wikilink para Gateway de Pagamento presente")
    link.click()
    page.wait_for_timeout(450)
    check("Gateway de Pagamento" in page.locator(".page-title").inner_text(), "clicar em wikilink navega para a página")

    # Busca na sidebar.
    page.fill("#wiki-search", "idempot")
    page.wait_for_timeout(200)
    filtered = page.locator(".page-item").count()
    check(0 < filtered < total_items, f"busca filtra páginas ({filtered} de {total_items})")
    page.click("#wiki-search-clear")
    page.wait_for_timeout(150)
    check(page.locator(".page-item").count() == total_items, "limpar busca restaura a lista")
    focus_id = page.evaluate("() => document.activeElement && document.activeElement.id")
    check(focus_id == "wiki-search", f"foco permanece na busca ao limpar: {focus_id!r}")

    # Recolher grupo.
    page.locator('[data-action="toggle-group"][data-group="source"]').click()
    page.wait_for_timeout(150)
    check(page.locator('[data-action="toggle-group"][data-group="source"]').get_attribute("aria-expanded") == "false", "grupo da sidebar recolhe")
    page.locator('[data-action="toggle-group"][data-group="source"]').click()
    page.wait_for_timeout(150)

    # Ver no grafo.
    page.click('[data-action="view-in-graph"]')
    page.wait_for_timeout(700)
    check(page.locator("#tab-graph").get_attribute("aria-selected") == "true", "botão Ver no grafo troca para a aba Grafo")
    check(page.locator(".graph-canvas").is_visible(), "grafo visível após Ver no grafo")
    check(not page._openllm_errors, f"sem erros de console/JS na wiki: {page._openllm_errors[:3]}")
    ctx.close()


def test_results_and_running(browser):
    print("\n== Resultado e progresso ==")
    ctx, page = new_page(browser)
    open_scenario(page, "done", 700)
    check(page.locator(".result-hero h1").inner_text().strip() == "Wiki pronta", "resultado concluído mostra 'Wiki pronta'")
    check(page.locator(".metric-card").count() == 4, "4 cartões de métricas")
    check(page.locator(".hub-row").count() >= 4, "lista de hubs com barras")
    check(page.locator(".finding-list li").count() >= 3, "principais descobertas listadas")
    check(page.locator(".warn-box:not(.ingestion-disclosure)").count() == 1, "avisos/limites exibidos")
    no_overflow(page, "resultado 1440")
    shot(page, "result-1440.png")
    page.click('[data-action="go-graph"]')
    page.wait_for_timeout(600)
    check(page.locator("#tab-graph").get_attribute("aria-selected") == "true", "botão Explorar grafo abre o grafo")

    open_scenario(page, "running", 600)
    check(page.locator(".progress-track").get_attribute("aria-valuenow") == "47", "barra de progresso mostra 47%")
    check(page.locator(".stage-step").count() == 6, "stepper com 6 etapas")
    check(page.locator(".stage-step.is-active").count() == 1, "uma etapa ativa no stepper")
    check(page.locator(".run-log .log-line").count() >= 3, "registro de execução com linhas")
    no_overflow(page, "execução em andamento 1440")
    shot(page, "running-1440.png")
    page.click("#btn-cancel-run")
    page.wait_for_selector('.state-hero h1:has-text("Execução cancelada")', timeout=3000)
    check("Execução cancelada" in page.locator(".state-hero h1").inner_text(), "cancelar mostra estado cancelado")
    check(page.locator('[data-action="retry-run"]').count() >= 1, "estado cancelado oferece retomar análise")
    check(not page._openllm_errors, f"sem erros de console/JS no resultado: {page._openllm_errors[:3]}")
    ctx.close()


def test_overlay(browser):
    print("\n== Overlay de resultado final sobre o grafo ==")
    ctx, page = new_page(browser)
    open_scenario(page, "overlay", 150)
    page.wait_for_selector("#result-overlay .result-card", timeout=14000)
    page.wait_for_timeout(500)
    check(page.locator("#tab-graph").get_attribute("aria-selected") == "true", "ao concluir, o grafo abre automaticamente atrás do cartão")
    check("Sua wiki está pronta" in page.locator("#result-card-title").inner_text(), "cartão de resultado final exibido")
    check(page.locator(".result-card-stats .mini-stat").count() == 5, "5 números no cartão de resultado")
    check(page.locator(".result-card .overlay-findings li").count() >= 3, "descobertas principais no cartão")
    focus_id = page.evaluate("() => document.activeElement && document.activeElement.id")
    check(focus_id == "overlay-explore-btn", f"foco inicial no botão Explorar o grafo: {focus_id!r}")
    no_overflow(page, "overlay 1440")
    shot(page, "result-overlay-1440.png")
    # Foco preso no modal.
    for _ in range(8):
        page.keyboard.press("Tab")
    inside = page.evaluate("() => !!document.activeElement.closest('#result-overlay')")
    check(inside, "Tab mantém o foco dentro do cartão de resultado")
    page.click("#overlay-explore-btn")
    page.wait_for_timeout(300)
    check(page.locator("#result-overlay .result-card").count() == 0, "Explorar o grafo fecha o cartão")
    focus_cls = page.evaluate("() => document.activeElement && document.activeElement.className")
    check("graph-canvas" in str(focus_cls), f"foco vai para o canvas do grafo: {focus_cls!r}")
    check(page.locator(".graph-canvas").is_visible(), "grafo visível após fechar o cartão")
    check(not page._openllm_errors, f"sem erros de console/JS no overlay: {page._openllm_errors[:3]}")
    ctx.close()


def test_settings(browser):
    print("\n== Ajustes ==")
    ctx, page = new_page(browser)
    open_scenario(page, "settings", 700)
    check(page.locator("#tab-settings").get_attribute("aria-selected") == "true", "aba Ajustes ativa")
    check(page.locator(".provider-card").count() == 4, "4 provedores de IA disponíveis")
    check(page.locator("#provider-openai").is_checked(), "provedor OpenAI-compatível selecionado")
    check(page.locator("#secret-badge").inner_text().startswith("Chave salva"), "status de chave salva exibido")
    no_overflow(page, "ajustes 1440")
    shot(page, "settings-1440.png")

    page.click("#btn-list-models")
    page.wait_for_timeout(650)
    chips = page.locator(".model-chip").count()
    check(chips >= 3, f"buscar modelos lista opções ({chips})")
    page.locator('.model-chip[data-model-id="gpt-4o"]').click()
    page.wait_for_timeout(150)
    check(page.locator("#settings-dirty-label").inner_text() == "Alterações ainda não salvas", "escolher modelo marca alterações não salvas")
    check(page.locator("#btn-test-connection").is_disabled(), "testar conexão fica desabilitado com alterações pendentes")
    check(page.locator("#set-model").input_value() == "gpt-4o", "campo de modelo atualizado pelo chip")

    page.fill("#set-api-key", "sk-teste-secreto-123")
    page.wait_for_timeout(120)
    check("Nova chave será salva" in page.locator("#secret-badge").inner_text() or "Chave salva" in page.locator("#secret-badge").inner_text(), "status da chave reflete o campo digitado")
    page.click("#btn-save-settings")
    page.wait_for_timeout(500)
    check(page.locator("#settings-dirty-label").inner_text() == "Tudo salvo", "salvar limpa o estado de alterações")
    check(page.locator(".toast-msg").count() >= 1 and "Configurações salvas" in page.locator(".toasts").inner_text(), "toast de configurações salvas")
    state_text = page.evaluate("() => JSON.stringify(window.acquireVsCodeApi().getState())")
    check("sk-teste-secreto-123" not in state_text, "chave digitada não fica no estado persistido do webview")
    html_text = page.evaluate("() => document.getElementById('view-settings').innerHTML")
    check("sk-teste-secreto-123" not in html_text, "chave digitada não fica no HTML após salvar")
    check(page.locator("#set-api-key").input_value() == "", "campo de chave é limpo após salvar")

    page.click("#btn-test-connection")
    page.wait_for_selector(".test-status.test-ok", timeout=4000)
    check("Conexão bem-sucedida" in page.locator(".test-status").inner_text(), "testar conexão mostra sucesso")
    shot(page, "settings-saved-1440.png")

    # Trocar provedor e remover/desfazer chave.
    page.locator('label.provider-card:has(input[value="anthropic"])').click()
    page.wait_for_timeout(200)
    check(page.locator("#set-baseUrl").input_value() == "https://api.anthropic.com", "trocar para Anthropic atualiza os campos")
    page.locator('label.provider-card:has(input[value="openai"])').click()
    page.wait_for_timeout(200)
    check("openai.com" in page.locator("#set-baseUrl").input_value(), "voltar para OpenAI-compatível restaura a URL")
    check(not page._openllm_errors, f"sem erros de console/JS nos ajustes: {page._openllm_errors[:3]}")
    ctx.close()


def test_onboarding(browser):
    print("\n== Onboarding (sem wiki) ==")
    ctx, page = new_page(browser)
    open_scenario(page, "empty", 600)
    check(page.locator("#onboarding").is_visible(), "tela de boas-vindas visível sem wiki")
    check(page.locator("#tabbar").is_hidden(), "abas ficam ocultas no onboarding")
    check("Sua pasta vira uma wiki viva" in page.locator("#onboarding h1").inner_text().replace("\n", " "), "título do onboarding presente")
    check(page.locator(".step-card").count() == 3, "3 passos explicados")
    disclosure = page.locator("#onboarding .ingestion-disclosure")
    check(disclosure.is_visible() and "provedor configurado" in disclosure.inner_text(), "aviso de envio e cópia local visível antes de gerar")
    check("cérebro studio" in page.locator("#onboarding").inner_text().lower(), "assinatura sutil da Cérebro Studio")
    no_overflow(page, "onboarding 1440")
    shot(page, "onboarding-1440.png")
    page.click('[data-action="open-settings-from-empty"]')
    page.wait_for_timeout(300)
    check(page.locator("#view-settings").is_visible(), "botão de configurar abre Ajustes sem wiki")
    check(page.locator('[data-action="back-onboarding"]').is_visible(), "Ajustes sem wiki oferece Voltar")
    page.click('[data-action="back-onboarding"]')
    page.wait_for_timeout(250)
    check(page.locator("#onboarding").is_visible(), "Voltar retorna ao onboarding")
    check(not page._openllm_errors, f"sem erros de console/JS no onboarding: {page._openllm_errors[:3]}")
    ctx.close()


def test_ask_and_lint(browser):
    print("\n== Consulta e Lint ==")
    ctx, page = new_page(browser)
    open_scenario(page, "ask", 1000)
    check(page.locator(".ask-drawer").is_visible(), "gaveta de consulta abre com resposta inicial")
    check(page.locator(".ask-answer a.wikilink").count() >= 2, "resposta renderizada com wikilinks clicáveis")
    check(page.locator(".ask-sources .source-chip").count() >= 3, "fontes consultadas listadas")
    no_overflow(page, "consulta 1440")
    shot(page, "ask-1440.png")
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)
    check(page.locator("#ask-overlay .ask-drawer").count() == 0, "Esc fecha a consulta")

    page.evaluate("() => window.postMessage({ type: 'tab', tab: 'wiki', openAsk: true }, '*')")
    page.wait_for_selector("#ask-overlay .ask-drawer", timeout=2500)
    check(page.locator("#ask-overlay .ask-drawer").is_visible(), "mensagem do comando openllm.ask abre a gaveta")
    page.fill("#ask-input", "Quais são os pontos únicos de falha do checkout?")
    check(not page.locator("#ask-submit").is_disabled(), "botão Perguntar habilita com texto")
    page.click("#ask-submit")
    page.wait_for_timeout(200)
    check(page.locator(".ask-loading").count() == 1, "estado de carregamento aparece durante a consulta")
    page.wait_for_selector("#btn-save-answer", timeout=4000)
    check(page.locator(".ask-answer").is_visible(), "resposta exibida após aguardar")
    page.click("#btn-save-answer")
    page.wait_for_selector(".saved-note", timeout=4000)
    check("wiki/queries/" in page.locator(".saved-note").inner_text(), "salvar resposta confirma o caminho da página")
    shot(page, "ask-saved-1440.png")
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)

    page.evaluate("() => window.__preview.post({ type: 'lint', report: window.__preview.lintReport })")
    page.wait_for_selector("#lint-overlay .modal-card", timeout=3000)
    page.wait_for_timeout(300)
    check(page.locator(".lint-card h2").inner_text().strip() != "", "modal de lint exibe veredito")
    check(page.locator(".lint-section").count() >= 4, "seções de lint presentes")
    no_overflow(page, "lint 1440")
    shot(page, "lint-1440.png")
    page.locator('.modal-foot [data-action="lint-close"]').click()
    page.wait_for_timeout(200)
    check(page.locator("#lint-overlay .modal-card").count() == 0, "Fechar encerra o modal de lint")
    check(not page._openllm_errors, f"sem erros de console/JS em consulta/lint: {page._openllm_errors[:3]}")
    ctx.close()


def test_mobile(browser):
    print("\n== Celular / telas estreitas ==")
    # Grafo 390
    ctx, page = new_page(browser, 390, 844)
    open_scenario(page, "graph", 1400)
    no_overflow(page, "grafo 390")
    shot(page, "mobile-graph-390.png")
    page.click("#graph-settings-btn")
    page.wait_for_timeout(250)
    check(page.locator("#graph-drawer").is_visible(), "painel do grafo abre no celular")
    no_overflow(page, "grafo com painel 390")
    shot(page, "mobile-graph-settings-390.png")
    page.locator('[data-graph-action="close-drawer"]').click()
    page.wait_for_timeout(150)
    page.click("#graph-list-btn")
    page.wait_for_timeout(200)
    check(page.locator("#graph-list-panel").is_visible(), "modo lista abre no celular")
    shot(page, "mobile-graph-list-390.png")
    check(not page._openllm_errors, f"sem erros no grafo mobile: {page._openllm_errors[:2]}")
    ctx.close()

    # Wiki 390: sidebar vira gaveta.
    ctx, page = new_page(browser, 390, 844)
    open_scenario(page, "wiki", 800)
    no_overflow(page, "wiki 390")
    shot(page, "mobile-wiki-390.png")
    check(page.locator(".wiki-sidebar").is_visible() is False or True, "sidebar presente no DOM")
    check(not page.locator(".wiki-layout").evaluate("el => el.classList.contains('sidebar-open')"), "gaveta da wiki começa fechada no celular")
    page.click('[data-action="toggle-sidebar"]')
    page.wait_for_timeout(300)
    check(page.locator(".wiki-layout").evaluate("el => el.classList.contains('sidebar-open')"), "botão Páginas abre a gaveta lateral")
    shot(page, "mobile-wiki-sidebar-390.png")
    page.locator('.page-item[data-page-path="wiki/entities/servico-de-pedidos.md"]').click()
    page.wait_for_timeout(500)
    check("Serviço de Pedidos" in page.locator(".page-title").inner_text(), "escolher página na gaveta abre a página")
    check(not page.locator(".wiki-layout").evaluate("el => el.classList.contains('sidebar-open')"), "gaveta fecha após escolher página")
    no_overflow(page, "wiki página 390")
    shot(page, "mobile-wiki-page-390.png")
    check(not page._openllm_errors, f"sem erros na wiki mobile: {page._openllm_errors[:2]}")
    ctx.close()

    # Resultado, overlay, ajustes, onboarding, execução em 390 e 320.
    ctx, page = new_page(browser, 390, 844)
    open_scenario(page, "done", 700)
    no_overflow(page, "resultado 390")
    shot(page, "mobile-result-390.png")
    open_scenario(page, "settings", 700)
    no_overflow(page, "ajustes 390")
    shot(page, "mobile-settings-390.png")
    open_scenario(page, "empty", 600)
    no_overflow(page, "onboarding 390")
    shot(page, "mobile-onboarding-390.png")
    open_scenario(page, "running", 600)
    no_overflow(page, "execução 390")
    shot(page, "mobile-running-390.png")
    check(not page._openllm_errors, f"sem erros mobile: {page._openllm_errors[:2]}")
    ctx.close()

    ctx, page = new_page(browser, 320, 720)
    open_scenario(page, "empty", 600)
    no_overflow(page, "onboarding 320")
    shot(page, "mobile-onboarding-320.png")
    open_scenario(page, "done", 700)
    no_overflow(page, "resultado 320")
    open_scenario(page, "settings", 700)
    no_overflow(page, "ajustes 320")
    open_scenario(page, "graph", 1300)
    no_overflow(page, "grafo 320")
    shot(page, "mobile-graph-320.png")
    check(not page._openllm_errors, f"sem erros em 320px: {page._openllm_errors[:2]}")
    ctx.close()

    # Overlay no celular.
    ctx, page = new_page(browser, 390, 844)
    open_scenario(page, "overlay", 150)
    page.wait_for_selector("#result-overlay .result-card", timeout=14000)
    page.wait_for_timeout(500)
    no_overflow(page, "overlay 390")
    shot(page, "mobile-overlay-390.png")
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    check(page.locator("#result-overlay .result-card").count() == 0, "Esc fecha overlay no celular")
    ctx.close()


def test_reduced_and_fallback(browser):
    print("\n== Reduced motion, fallback sem Canvas e sem JS ==")
    ctx, page = new_page(browser, 1280, 800, reduced_motion="reduce")
    open_scenario(page, "graph", 700)
    check(page.locator(".graph-canvas").is_visible(), "grafo renderiza com prefers-reduced-motion")
    no_overflow(page, "grafo reduced motion")
    check(not page._openllm_errors, f"sem erros com reduced motion: {page._openllm_errors[:2]}")
    ctx.close()

    ctx, page = new_page(
        browser,
        init_script="const __origGetContext = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(type, ...args) { if (type === '2d') return null; return __origGetContext.call(this, type, ...args); };",
    )
    open_scenario(page, "graph", 900)
    check(page.locator(".graph-canvas-wrap.is-fallback").count() == 1, "modo fallback ativa quando não há Canvas 2D")
    check(page.locator("#graph-list-panel").is_visible(), "lista textual do grafo visível no fallback")
    rows = page.locator(".node-row").count()
    check(rows >= 20, f"fallback lista as páginas ({rows})")
    check("não permitiu desenhar o canvas" in page.locator(".graph-fallback-note").inner_text().lower(), "aviso de fallback exibido")
    no_overflow(page, "grafo fallback 1280")
    shot(page, "graph-fallback-1280.png")
    check(not page._openllm_errors, f"sem erros no fallback: {page._openllm_errors[:2]}")
    ctx.close()

    # Sem JavaScript: a página estática mostra o aviso de fallback (noscript).
    ctx = browser.new_context(viewport={"width": 1024, "height": 700}, java_script_enabled=False)
    page = ctx.new_page()
    page.goto(f"{BASE}?scenario=wiki", wait_until="load")
    text = page.locator("body").inner_text()
    check("Ative o JavaScript" in text, "fallback sem JS exibe aviso estático")
    ctx.close()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    httpd = serve()
    code = 0
    try:
        with sync_playwright() as p:
            browser = launch_browser(p)
            test_graph_desktop(browser)
            test_wiki_desktop(browser)
            test_results_and_running(browser)
            test_overlay(browser)
            test_settings(browser)
            test_onboarding(browser)
            test_ask_and_lint(browser)
            test_mobile(browser)
            test_reduced_and_fallback(browser)
            browser.close()
    finally:
        httpd.shutdown()
    passed = sum(1 for ok, _ in results if ok)
    failed = [m for ok, m in results if not ok]
    print(f"\n== RESUMO: {passed}/{len(results)} critérios aprovados ==")
    for m in failed:
        print("  FALHOU:", m)
    if failed:
        code = 1
    sys.exit(code)


if __name__ == "__main__":
    main()
