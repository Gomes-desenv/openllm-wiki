# Runbook de testes — OpenLLM Wiki 0.3.1

> **OpenLLM Wiki · documentação** — [Início](../README.md) · [Índice](README.md) · [Arquitetura](ARQUITETURA.md) · [Estudo](ESTUDO-LLM-WIKI.md) · [QA](PLANO-QA.md) · [Testes](TESTES.md) · [Checklist de revisão](REVISAO-CHECKLIST.md) · [Revisão Fase 1](REVISAO-FASE1.md)

Este documento descreve os comandos e resultados de validação da versão **OpenLLM Wiki
0.3.1** (`cerebro-studio.openllm-wiki`). A suíte automática usa provedores falsos e
servidores locais; não envia conteúdo a provedores de IA nem consome créditos.

- Plano de testes, matriz de casos (`SC`, `DM`, `RW`, `PR`, `JS`, `NR`, `MG`, `WR`,
  `GR`, `IN`, `CN`, `ER`, `LT`, `RT`, `PV`, `LM`, `ING`, `PT`, `TR`, `VS`, `E2E`,
  `AC`, `PK`, `PF`), severidades e lacunas `L-01..L-26`: `docs/PLANO-QA.md`.
- Especificação vinculante: `docs/ARQUITETURA.md`.
- Fixtures e helpers: `test/`. Entrada executada pelo VS Code: `integration/index.ts`.

Os testes de código usam o runner nativo do Node (`node --test`), `esbuild` e
`typescript`. A verificação visual usa Playwright/Python, instalada separadamente.
O workflow de CI executa os testes unitários, integração no VS Code estável e mínimo,
e verificação visual em Chromium.

---

## 1. Ambiente e caminhos

| Item | Neste ambiente |
| --- | --- |
| Node / npm | Node 24 no CI; Node 26.15.0 no ambiente local de validação |
| VS Code real | 1.151.0 x64 no ambiente local; CI testa a versão estável e a mínima 1.95.0 |
| Verificação visual | Python 3.12 + Playwright 1.66.0 + Chromium no CI |

Nos comandos abaixo, `node` significa o caminho completo acima quando o Node não
estiver no `PATH`:

```sh
npm test
npm run typecheck
npm run test:types
npm run test:integration
npm run build:production
npm run package
python scripts/preview/verify.py
```

**Evidência local da 0.3.1:** 73 testes passaram, nenhum falhou e 2 testes de links
simbólicos para arquivos foram pulados porque o Windows não permitiu criá-los;
35/35 testes de integração passaram no VS Code 1.151.0; 153/153 critérios da
prévia visual passaram. Esses números são aprovação de casos executados, não
cobertura percentual de código. O projeto não configura medidor de cobertura.

O `.gitignore` ignora `out-test/`; `test/` e `integration/` estão no
`.vscodeignore`, então nada disso vai para o VSIX.

---

## 2. Estrutura

```
test/
  fixtures/
    sample-folder/           # "sistema" de 11 arquivos (software) usada como pasta de origem
    llm/                     # respostas simuladas do modelo e erros HTTP
  helpers/
    paths.ts                 # raiz do repo, fixtures, out-test
    fake-provider.ts         # LlmProvider roteirizado (streaming, atraso, cancelamento, erro)
    fake-fetch.ts            # fetch() falso com Response real do Node e respostas prontas
    fs-cases.ts              # pastas temporárias + casos de borda reais de filesystem
    assertions.ts            # oráculos: frontmatter YAML, wikilinks, UTF-8 sem BOM/CRLF
    vscode-stub.ts           # API `vscode` falsa (config, commands, window, webview, watchers)
  unit/                      # testes com node:test (o smoke atual mora aqui)
    harness.smoke.test.ts
  build.mjs                  # esbuild: test/unit/**/*.test.ts -> out-test/unit/*.test.mjs
  run.mjs                    # compila e executa node --test
  tsconfig.test.json         # typecheck de test/ e integration/ (noEmit)
integration/
  build.mjs                  # esbuild: integration/index.ts -> out-test/integration/index.js
  index.ts                   # entrada do Extension Host: exporta run(testsRoot, callback)
  harness.ts                 # mini runner (sem mocha): suítes, timeout por teste, resultados
  context.ts                 # utilitários dentro do Extension Host (workspace, config, abas, espera)
  fake-llm-server.ts         # servidor HTTP local OpenAI-compatível em 127.0.0.1
  shared.ts                  # estado e limpezas compartilhadas entre suítes
  suite/
    01-activation.ts         # VS-02, VS-04, VS-04b (extensão ativa, manifesto, ícone)
    02-commands.ts           # VS-03, PT-24, VS-01 (comandos registrados no VS Code)
    03-settings.ts           # VS-04c, VS-04d (padrões e escopo das configurações)
    04-generate.ts           # VS-05, ING-01/02, RW-02/07, WR-05/06/08/11/12/13, GR-08/16, VS-07, IN-02, VS-06
    05-panel-tree.ts         # VS-10, VS-10b, VS-11, VS-14 (painel único, container, menus)
    06-lint-refresh.ts       # VS-08, LT-09/10/11, VS-09, WR-09 (lint sem IA, refresh do grafo)
    index.ts                 # ordem das suítes
  run.mjs                    # build da extensão + bundle + lança o Code.exe + relatório
docs/TESTES.md               # este runbook
```

---

## 3. Testes unitários e de contrato (`test/`)

### 3.1 Como rodar

```powershell
& $node test/run.mjs              # compila tudo e roda todos os arquivos
& $node test/run.mjs cache        # só arquivos cujo caminho contém "cache"
& $node test/build.mjs            # só compila (útil para depurar erro de build)
```

O exit code é o do `node --test` (0 = tudo passou).

### 3.2 Como funciona o build

`test/build.mjs` usa `esbuild` para empacotar **cada** `test/unit/**/*.test.ts`
como ESM (`out-test/unit/*.test.mjs`, Node ≥ 22, sourcemap inline). Regras:

- `vscode` é aliasado para `test/helpers/vscode-stub.ts`. Assim, um módulo de
  `src/` que importa `vscode` roda no Node puro.
- `yaml`, `markdown-it` e `d3-force` ficam externos e são resolvidos de
  `node_modules` em runtime.
- O bundle é autocontido; por isso os testes de contrato podem importar
  `../../src/...` diretamente (Fase 2), sem etapa de build prévia de `src/`.
- Importar `src/types.ts` é seguro em qualquer fase: é só tipos.

Limitação conhecida: só é possível testar módulos de `src/` que não dependam de
API de navegador (`document`, `window`) fora dos pontos cobertos pelo stub — os
módulos puros da webview (`graph.ts`, `markdown.ts`, `icons.ts`) podem ser
testados com o stub; lógica de DOM real fica para o harness de preview (E2E).

### 3.3 Convenção para novos testes (Fase 2)

- Um arquivo por área da matriz: ex. `test/unit/scanner.test.ts` (cobre `SC-01..`),
  `test/unit/prompts.test.ts` (`PR-*`), `test/unit/state.test.ts` (`TR-*`).
- Nome do teste começa pelo ID da matriz: `test('SC-03: ignora node_modules e .git', ...)`.
- Sempre feche recursos: `fs-cases` cria pastas em `os.tmpdir()` e `t.after(() => removeDir(dir))`.
- Casos de borda de filesystem usam `addEdgeCases(root)` (`test/helpers/fs-cases.ts`),
  que cria: binário com NUL (`bin/disfarcado.ts`), extensão desconhecida, lockfiles,
  minificados, pastas excluídas (`.git`, `node_modules`, `dist`, `out`, `coverage`,
  `.vscode`, `vendor`, `target`, `__pycache__`, `.venv`, `openllm-wiki/...`), arquivos
  de `maxFileBytes` e `maxFileBytes + 1`, nomes Unicode/espaço/`#`/`%`/emoji,
  vazios, BOM+CRLF, UTF-16LE, `dup/a/index.md` e `dup/b/index.md`, `wiki` dentro da
  pasta analisada, 30 níveis, nome longo, arquivos somente leitura, injeção de prompt
  no conteúdo, links de diretório (junction), link de arquivo, anel de links,
  `N` arquivos extras (`manyFiles`). Os links são criados em melhor esforço: o
  teste verifica `edge.dirLinks`/`edge.fileLinks` e pula com diagnóstico se o
  ambiente negar.
- `treeHashes(root)` (de `fs-cases.ts`) é o oráculo de "pasta original intacta":
  capture antes de gerar a wiki, recalcule depois ignorando `openllm-wiki/` e compare.
- Configuração do stub: `vscode.__state.reset()` antes de cada teste e
  `vscode.workspace.getConfiguration('openllm').update('provider', 'openai', ...)`
  (`__state.configUpdates` registra as escritas).
- Para `activate(context)` unitário: `vscode.createFakeContext()` devolve
  `subscriptions`, `secrets`, `workspaceState`, `globalState`, `extensionUri`.
- `FakeLlmProvider` (`script` de passos: texto, `{ text, tokens, delayMs }`,
  `{ error, message }`, `{ hang: true }`, `{ throw }`, `{ raw }`) grava todas as
  chamadas em `provider.calls` (system, user, maxOutputTokens, temperature, aborted)
  e emite `onToken`. Sem resposta roteirizada lança `FakeLlmError('unexpected-call')`.
- `createFakeFetch(responders)` grava URL, método, headers, body e `signal.aborted`;
  presets: `openAiCompletion`, `openAiCompletionParts`, `anthropicCompletion`,
  `geminiCompletion`, `jsonResponse`, `textResponse`, `httpErrorResponse(401|403|429|5xx)`,
  `networkFailure`, `hang`, `delayed(ms, next)`, `sequence(...)`.

### 3.4 Fixtures

- `test/fixtures/sample-folder/` — 11 arquivos com conteúdo realista (domínio
  `software`, 4 arquivos de código). Nunca edite a fixture durante um teste: copie
  com `makeSampleWorkspace()`.
- `test/fixtures/llm/` — respostas para roteirizar o modelo:
  `batch-ok.json`, `batch-fenced.json` (cercado por ```` ```json ````),
  `batch-prose.json` (texto antes/depois e ids sem colchetes), `batch-trailing-commas.json`,
  `batch-invalid.json`, `batch-invalid-2.json`, `batch-missing-fields.json`,
  `batch-bad-relations.json`, `synthesis-ok.json`, `synthesis-6-themes.json`,
  `synthesis-no-overview.json`, `query-answer.md`, `models-openai.json`,
  `models-anthropic.json`, `models-gemini.json`, `http-401.json`, `http-429.json`,
  `http-500.json`, `http-not-json.txt`.

Os JSONs "sujos" (`batch-fenced`, `batch-prose`, `batch-trailing-commas`,
`batch-invalid*`) são intencionalmente inválidos para `JSON.parse` — o smoke test
prova isso.

### 3.5 Estado atual (17/12/2026)

`node test/run.mjs` → 34 testes, 34 aprovados.
Arquivos adicionados na Fase 2:
`test/unit/01-json-path-text.test.ts`,
`test/unit/02-scanner-cache-raw.test.ts`,
`test/unit/03-normalize-writer-graph.test.ts`,
`test/unit/04-llm-providers.test.ts`,
`test/unit/05-ingest-retrieval-lint.test.ts` e
`test/unit/06-config-panel-state.test.ts`.
Nova interface validada: barra animada de progresso, fila da geração ativa,
configuração da pasta central `openllm.outputRoot`, nome da pasta da wiki e aba
`Wikis` com lista das gerações já registradas.
Cobertura principal: varredura, snapshot/manifesto, cache, JSON, normalização,
fusões, grafo, provedores HTTP, VS Code LM, ingestão, consulta, lint e segredos.
`tsc -p test/tsconfig.test.json --noEmit` → exit 0.

---

## 4. Integração no VS Code real (`integration/`)

### 4.1 Como rodar

```powershell
& $node integration/run.mjs                          # tudo
& $node integration/run.mjs --only=04                # só a suíte 04 (substring: "suíte > teste")
& $node integration/run.mjs --only="WR-13"           # um teste específico
& $node integration/run.mjs --timeout=420000         # tempo máximo (padrão 300000 ms)
& $node integration/run.mjs --keep                   # preserva o perfil temporário
& $node integration/run.mjs --skip-build             # não roda node esbuild.js (usa out/extension.js atual)
& $node integration/run.mjs --verbose                # ecoa toda a saída do Code.exe
```

Pré-requisito: `src/extension.ts` deve existir e compilar (`node esbuild.js` gera
`out/extension.js`). Na Fase 1 o backend ainda estava em construção; na Fase 2 o
`run.mjs` faz o build da extensão e o bundle da integração automaticamente. Use
`--skip-build` para rodar sobre o `out/extension.js` já compilado.

Variáveis de ambiente opcionais: `OPENLLM_VSCODE_EXE` (caminho do `Code.exe`),
`OPENLLM_IT_TIMEOUT_MS`, `OPENLLM_TEST_ONLY`.

Exit codes do `run.mjs`:

| Código | Significado |
| --- | --- |
| 0 | relatório gravado, 0 falhas, 0 rejeições não tratadas, exit 0 do VS Code |
| 1 | teste(s) falharam, tempo esgotado, relatório ausente ou exit ≠ 0 |
| 2 | ambiente/build: VS Code não encontrado, `esbuild.js` falhou, bundle falhou |
| 3 | VS Code bloqueado pelo atualizador (`Code is currently being updated` / mutex `vscode-updating`) — não é bug da extensão |

O relatório fica em `out-test/integration-report.json`:

```json
{
  "startedAt": "...",
  "finishedAt": "...",
  "vscodeVersion": "1.149.0",
  "only": null,
  "counts": { "passed": 0, "failed": 0, "skipped": 0 },
  "unhandled": [],
  "results": [{ "suite": "04 geração de wiki (provedor OpenAI falso)", "name": "WR-13: ...", "status": "passed", "durationMs": 123 }]
}
```

### 4.2 O que o `run.mjs` faz

1. Localiza o `Code.exe` (`OPENLLM_VSCODE_EXE`, caminho padrão do Windows/macOS/Linux).
2. Roda `node esbuild.js` (a menos que `--skip-build`).
3. Empacota `integration/index.ts` → `out-test/integration/index.js` (CJS, external `vscode`).
4. Cria um **perfil temporário e isolado** em `os.tmpdir()/openllm-it-*`:
   `user-data/`, `extensions/` e uma pasta de trabalho com a cópia da fixture.
   Nada das configurações ou extensões do seu VS Code é tocado.
5. Executa:
   `Code.exe --extensionDevelopmentPath=<repo> --extensionTestsPath=<repo>/out-test/integration/index.js
   --user-data-dir=<tmp>/user-data --extensions-dir=<tmp>/extensions --disable-extensions
   --disable-workspace-trust --disable-telemetry --disable-updates --skip-welcome
   --skip-release-notes --disable-gpu --new-window <tmp>/workspace`
6. Remove `ELECTRON_RUN_AS_NODE`/`VSCODE_IPC_HOOK_CLI` do ambiente (se o comando for
   chamado de dentro de um terminal do VS Code, o `Code.exe` rodaria como Node).
7. Entrega o relay `OPENLLM_REPO_ROOT`, `OPENLLM_TEST_REPORT`, `OPENLLM_TEST_ONLY`, acompanha
   stdout/stderr, respeita o timeout (mata a árvore de processos com `taskkill /T /F`)
   e imprime o relatório, rejeições não tratadas e linhas de erro com "openllm" no
   `exthost.log` (até 25).
8. Se a execução falhar com relatório, preserva o perfil temporário e imprime o
   caminho para diagnóstico (`--keep` preserva sempre).

O mesmo entrypoint serve para depurar pelo VS Code. A configuração **Extension Tests**
em `.vscode/launch.json` já aponta `--extensionTestsPath=${workspaceFolder}/out-test/integration/index.js`
com `preLaunchTask: npm: build`. Para F5, rode antes `node integration/build.mjs`
(gera o bundle da integração) e `node esbuild.js` (ou deixe a task rodar); o perfil
usado será o do seu VS Code, diferente do perfil isolado do `run.mjs`.

### 4.3 Como as suítes conversam com a extensão

- Ativação: `getOpenLlmExtension().activate()` (não depende de abrir a view).
- Geração: `vscode.commands.executeCommand('openllm.generateWiki', vscode.Uri.file(workspace))`.
  O workspace de teste é uma cópia de `sample-folder` em `os.tmpdir()/openllm-qa-integration/`.
- Provedor de IA: a suíte 04 configura, no perfil temporário,
  `openllm.provider = openai`, `openllm.openai.baseUrl = http://127.0.0.1:<porta>/v1`,
  `openllm.openai.model = openllm-fake-model`. A URL local dispensa chave de API, então
  o caminho real do provedor HTTP é exercitado **sem nenhum gancho em `src/`**.
- O servidor `FakeOpenAiServer` (`integration/fake-llm-server.ts`) roda dentro do
  Extension Host em `127.0.0.1` (porta efêmera) e responde:
  - `GET /v1/models` → lista com `openllm-fake-model`;
  - `POST /v1/chat/completions` → classifica o prompt pelo conteúdo do usuário:
    - tem marcadores `=== ARQUIVO [F1]: caminho ===` → resposta de lote (default:
      uma fonte por arquivo, entidade "Sistema de exemplo", conceito "Fluxo principal",
      relação `contains`);
    - menciona síntese / `overview_markdown` → resposta de síntese (default: overview
      com `[[Sistema de exemplo]]`, `[[Fluxo principal]]` e um link inválido proposital
      `[[Página Inexistente de QA]]`, 2 temas, achados, riscos, perguntas sugeridas);
    - caso contrário → resposta de consulta em texto.
  - `server.mode` força erros: `http-401`, `http-403`, `http-429`, `http-500`,
    `http-503`, `invalid-json`, `no-content`, `hang`.
  - `server.behavior` sobrescreve as respostas (`batches`, `synthesis`, `query`);
    `server.requests` / `server.chatRequests` gravam tudo (headers, corpo, URL).
  - `parsePromptFiles(prompt)` e `classifyPrompt(prompt)` são exportados para
    inspeção nos testes.

  **Acoplamento consciente:** a classificação depende do formato de prompt da
  especificação (`=== ARQUIVO [F1]: caminho ===`, bloco de síntese com
  `overview_markdown`). Se o formato mudar em `src/`, atualize
  `fake-llm-server.ts` (e/ou o teste falhará com "esperava ao menos 1 lote + 1 síntese").

### 4.4 Suítes (ordem importa: 04 gera a wiki; 05 e 06 dependem dela)

| Suíte | Casos | O que valida |
| --- | --- | --- |
| 01 ativação e manifesto | VS-02, VS-04, VS-04b | extensão presente e ativa; `main` = `./out/extension.js`; container `openllm`, view `openllm.explorer`, chaves de configuração e `viewsWelcome`; ícone declarado existe em `media/` |
| 02 comandos | VS-03, PT-24, VS-01 | 7 comandos públicos + `openllm.openPage` registrados; comandos chamáveis pela paleta |
| 03 configurações | VS-04c, VS-04d | padrões do manifesto iguais à especificação; escopo `machine` nas configurações sensíveis; leitura/escrita no perfil de teste |
| 04 geração | VS-05, ING-01/02, RW-02/07, WR-05/06/08/11/12/13, GR-08/16, VS-07, IN-02/VS-06 | gera a wiki completa via comando com Uri: 8 arquivos obrigatórios, manifesto com 11 fontes e `raw/` de cada uma, pasta original intacta (hashes), 11 páginas de fonte + entidades + conceitos + sínteses, `index.md` com `fontes: N`, overview com frontmatter, wikilink inválido sanitizado, `graph.json` com 1 nó por página de conteúdo (`index.md` e `log.md` ficam fora, ARQUITETURA §3.5) e arestas válidas, painel webview aberto, 2ª execução sem mudanças = 0 chamadas ao modelo e `reused: true`, `log.md` com frontmatter `type: log`, corpo iniciado em `# Log de operações`, append-only com 2 entradas de ingestão, nenhum segredo em `.openllm/` nem `index.md` |
| 05 painel e árvore | VS-10, VS-10b, VS-11, VS-14 | `openllm.openGraph` abre 1 painel `openllm.panel`/"OpenLLM Wiki"; `openllm.openPanel` reutiliza; foco no container `workbench.view.extension.openllm` sem erro; view `tree` e menus com `openllm.hasWiki` |
| 06 lint e refresh | VS-08, LT-09/10/11, VS-09, WR-09 | `openllm.lint` grava `.openllm/lint.md` com data, anexa `## [data] lint \| Verificação de saúde` ao log sem reescrevê-lo e não chama o modelo; `openllm.refresh` recalcula `graph.json` (removido antes) com nós e arestas; `schema.md`/`purpose.md` permanecem |

Os IDs remetem à matriz de `docs/PLANO-QA.md`.

### 4.5 Limitações desta integração

- **Não usa mocha nem `@vscode/test-electron`**: o runner é `integration/harness.ts`
  (sequencial, timeout por teste, resultado JSON). Não há retries por teste nem
  cobertura; `before/after` são feitos por um teste comum da própria suíte.
- Localmente, a integração passou no VS Code 1.151.0 e 1.95.0. O workflow de CI
  também está configurado para instalar e testar a versão estável e a mínima.
- O `fake-llm-server.ts` é OpenAI-compatível; Anthropic, Gemini e `vscode-lm`
  dependem de testes unitários/de contrato (stub e `fake-fetch`), não desta suíte.
- A verificação Playwright cobre a prévia simulada da webview, não a webview Chromium
  real embutida no VS Code. A integração confirma que o painel abre no Extension Host.
  Essa diferença permanece uma limitação declarada.
- O perfil é temporário e descartável; nada persiste entre execuções (bom para
  isolamento; o cache entre execuções é testado dentro da mesma suíte).
- Suítes dependem de detalhes da especificação (nomes de arquivos, formato do log,
  campos de `state.json`/`RunResult`, mensagens de `viewsWelcome`, menus). Mudanças
  deliberadas nesses contratos exigem atualizar a suíte e registrar em `PLANO-QA`.
- Tempo de execução observado: cerca de 12 a 15 s no total (sobe um VS Code com
  perfil limpo); o timeout padrão do `run.mjs` é 300 s.

### 4.6 Histórico de execução e o bloqueio do atualizador (resolvido)

Na entrega da Fase 1, o instalador do VS Code (`CodeSetup-stable-b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97`)
estava em execução desde 08:27 e segurava o mutex `vscode-updating`; qualquer
tentativa de abrir o `Code.exe` terminava com:

```
Error: Code is currently being updated. Please wait for the update to complete before launching.
```

O `integration/run.mjs` detecta essa mensagem e sai com código 3 + orientação, para
não confundir com falha de teste. **Resolvido em 17/12/2026:** o instalador terminou,
o VS Code passou a reportar 1.151.0 e a integração rodou pela primeira vez.

**Primeira execução (09:25):** 27 passou, 2 falhou. As duas falhas eram suposições
do próprio teste, corrigidas em `integration/suite/04-generate.ts`:

1. `GR-08/GR-16` esperava 1 nó por página `.md` (18). O contrato (ARQUITETURA §3.5)
   exclui `index.md` e `log.md` do grafo: são 16 nós de conteúdo. O teste agora
   compara os nós com as páginas de conteúdo e verifica que as meta páginas ficam fora.
2. `WR-08` esperava que `log.md` começasse literalmente com `# Log de operações`.
   O arquivo tem frontmatter YAML (`type: log`, conforme §2.1) antes do título; o
   teste agora exige o frontmatter e confere o início do corpo. Fica registrada a
   ambiguidade de redação entre §2.1 e §2.2 da ARQUITETURA (ver `PLANO-QA.md`).

**Reexecução:** `29 passou, 0 falhou, 0 pulado`, exit 0, 14,4 s, no VS Code 1.151.0
(perfil temporário isolado, `--skip-build` sobre o `out/extension.js` compilado).
Relatório em `out-test/integration-report.json`.

**Fase 2, reexecução final:** o harness passou a validar também a CSP do painel
(`style-src ${webview.cspSource} 'unsafe-inline'`) e o fallback `<noscript>`.
Resultado atual: `30 passou, 0 falhou, 0 pulado`, exit 0, no VS Code 1.151.0,
duração de 10,2 s. Relatório atualizado em `out-test/integration-report.json`.

---

## 5. VSIX

O artefato atual é [`baixei-aqui/openllm-wiki-0.3.1.vsix`](../baixei-aqui/openllm-wiki-0.3.1.vsix).
`npm run package` gera o VSIX na raiz do repositório; copie-o para `baixei-aqui`
antes de instalar ou atualizar o artefato público.
O README contém o link de download público e a instalação recomendada por arquivo.
`README.md`, `media/icon.png` e `media/openllm-activity.svg` existem desde 17/12/2026
(L-15 resolvida para o pacote). O `.vscodeignore` deixou de excluir
`media/screenshots/**` para que as imagens do README apareçam na página da extensão
no VS Code e no Marketplace (PKG-06); o VSIX cresceu cerca de 6,3 MB por causa disso.

```powershell
npm run package
Copy-Item -LiteralPath .\openllm-wiki-0.3.1.vsix -Destination .\baixei-aqui\openllm-wiki-0.3.1.vsix -Force
# instalação em perfil isolado, sem tocar no VS Code do usuário:
$testProfile = Join-Path $env:TEMP 'openllm-wiki-vsix-test'
code --user-data-dir "$testProfile\ud" --extensions-dir "$testProfile\ext" --install-extension .\baixei-aqui\openllm-wiki-0.3.1.vsix
code --user-data-dir "$testProfile\ud" --extensions-dir "$testProfile\ext" --list-extensions --show-versions
```

**Histórico da v0.1.0, executado em 17/12/2026 (09:25):** `vsce package --no-dependencies --no-rewrite-relative-links`
gerou `openllm-wiki-0.1.0.vsix` com 42 arquivos e cerca de 6,9 MB (inclui `README.md`,
`LICENSE`, `CHANGELOG.md`, `out/extension.js`, `media/webview.js`, `media/webview.css`,
`media/icon.png`, `media/openllm-activity.svg` e as 31 capturas de `media/screenshots/`;
não inclui `src/`, `test/`, `integration/`, `docs/`, `scripts/`, `node_modules/`,
`out-test/`). O VSIX foi instalado no perfil do usuário com
`code --install-extension openllm-wiki-0.1.0.vsix --force` e o `README.md` instalado ficou
idêntico ao do repositório (mesmo hash), com `media/screenshots/` presente.

**Por que `--no-rewrite-relative-links`:** sem a flag, o `vsce` reescreve as imagens
relativas do README para `https://github.com/Gomes-desenv/openllm-wiki/raw/HEAD/...`.
Enquanto o repositório não estiver publicado, isso deixa as imagens quebradas na
página da extensão instalada pelo VSIX. Com a flag, o README continua apontando para
`media/...` e o VS Code resolve as imagens da própria pasta da extensão. O script
`package` do `package.json` ainda não passa a flag (pedido ao Sênior).

Observação de empacotamento (PKG-04): `package.json` chama `npm run build` sem
`--production`, então `out/extension.js` e `media/webview.js` vão com sourcemap
inline e sem minificação; para a release, rode `node esbuild.js --production` antes
de `vsce package` (decisão do Sênior). Conferir sempre com `vsce ls --no-dependencies`
e com a listagem do zip.

---

## 6. Evidências e relato de bugs (Fase 2)

- Todo bug sai com: ID (`BUG-<ÁREA>-<nn>`), caso da matriz, severidade
  (S1–S4, ver `PLANO-QA.md`), ambiente (`VS Code 1.149.0`, Windows, Node 26),
  passos, esperado × obtido, evidência (trecho de `out-test/integration-report.json`,
  linha do `exthost.log` ou caminho do artefato) e suspeita de causa (opcional).
- Unitários: anexar nome do teste, mensagem do assert e, se útil, o arquivo em
  `out-test/unit/`.
- Integração: anexar a entrada relevante do relatório e a saída do `run.mjs`; em
  falha, o perfil temporário fica em `os.tmpdir()/openllm-it-*` (log do exthost em
  `user-data/logs/**/exthost/exthost.log`).
- Resultado de execução completa: resumo `N passou, M falhou, K pulado` + exit code.
- A QA não corrige `src/`; cada bug volta para o responsável com a evidência acima.

---

## 7. Decisões e aprovações pendentes (resumo)

| Pedido | Para quê | Estado |
| --- | --- | --- |
| Scripts de teste e empacotamento em `package.json` | comandos reproduzíveis | implementados; consulte `npm run` e o workflow |
| Integração em VS Code mínimo e estável | validar `engines.vscode` | configurada na matriz de CI; acompanhar o resultado do workflow |
| Playwright para a prévia visual | responsividade, navegação e acessibilidade de teclado | 153 critérios passam localmente; execução configurada no CI |
| E2E na webview Chromium real do VS Code | exercitar o painel hospedado no Extension Host | ainda não automatizado; integração valida abertura e ciclo de vida do painel |
| Cobertura de código | medir linhas e branches executados | não configurada; não confundir taxa de aprovação de testes com cobertura |
