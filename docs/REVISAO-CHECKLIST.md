# Checklist de revisão — OpenLLM Wiki

> **OpenLLM Wiki · documentação** — [Início](../README.md) · [Índice](README.md) · [Arquitetura](ARQUITETURA.md) · [Estudo](ESTUDO-LLM-WIKI.md) · [QA](PLANO-QA.md) · [Testes](TESTES.md) · [Checklist de revisão](REVISAO-CHECKLIST.md) · [Revisão Fase 1](REVISAO-FASE1.md)

**Dono:** Revisor (revisão, segurança e publicação). **Referência atual:** OpenLLM Wiki 0.3.0, 18/12/2026.
**Escopo:** checklist reutilizável de segurança, UX, acessibilidade, empacotamento e publicação. Os estados vazios abaixo são um formulário de revisão, não evidência da versão atual; consulte [`TESTES.md`](TESTES.md) para os resultados verificados.

## Como usar

- **P0 (bloqueante):** impede entregar, causa perda de dados, vaza segredo ou quebra segurança/instalação. Qualquer P0 aberto reprova a entrega.
- **P1 (importante):** não bloqueia sozinho, mas frustra o usuário, gera custo inesperado ou dívida séria. Precisa de correção ou justificativa registrada no `REVISAO-FINAL.md`.
- **P2 (sugestão):** polimento, documentação ou melhoria incremental.
- **Status:** `[ ]` não verificado, `[x]` conforme com evidência, `[!]` não conforme (abrir achado), `[-]` não se aplica (justificar).
- **Evidência obrigatória na Fase 2:** `arquivo:linha`, comando executado e resultado, ou saída de teste. Sem evidência, o item fica `[ ]`.

---

## 1. Segurança (SEG)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| SEG-01 | P0 | HTML do webview usa CSP restritiva com nonce por carregamento: `default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'` e nenhum `unsafe-inline`/`unsafe-eval`/`*`/`http:` | Ler o HTML gerado em `panel.ts` e conferir a string final montada | [ ] |
| SEG-02 | P0 | Nonce é aleatório por painel (`crypto.randomBytes`/`randomUUID`), não fixo nem derivado de data/hora | `grep -n "nonce" src/panel.ts` | [ ] |
| SEG-03 | P0 | `localResourceRoots` restrito à pasta `media` da extensão (ou raiz explicitamente decidida e justificada); nenhum recurso remoto (fonte, script, CSS, imagem) é carregado | `panel.ts` (`createWebviewPanel`) e busca por `http://`/`https://` em `media/` e `src/webview-src/` | [ ] |
| SEG-04 | P0 | Nenhum HTML gerado dinamicamente com `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write` a partir de conteúdo de página, modelo ou arquivo (títulos, resumos, tooltips, toasts, chips, backlinks, busca, legenda, cartão de resultado) | `grep -nE "innerHTML\|outerHTML\|insertAdjacentHTML\|document\.write" src/webview-src/**` e revisão manual de cada ocorrência; texto sempre via `textContent`/`createElement` | [ ] |
| SEG-05 | P0 | Markdown renderizado com `markdown-it` em `html: false`; links perigosos (`javascript:`, `data:`, `vbscript:`, `file:`) bloqueados; regras próprias de wikilink/link/imagem passam por `md.validateLink` ou allowlist `http:`/`https:`/`mailto:`/`#`/relativo | `src/webview-src/markdown.ts`; teste unitário com `[x](javascript:alert(1))`, `<img onerror>`, `<script>`, `[[x|" onmouseover=]]` | [ ] |
| SEG-06 | P0 | Nenhum `style="..."` inline em HTML gerado (CSP sem `unsafe-inline` bloqueia atributo `style`); estilos dinâmicos só via CSSOM (`el.style.x`) ou classes; nenhum `<style>` injetado | Busca por `style="` em template strings de `src/**` e `src/webview-src/**` | [ ] |
| SEG-07 | P0 | Abertura de arquivo pelo webview (`openPage`, `openInEditor`, `saveAnswer`, qualquer caminho vindo do webview) resolve com `path.resolve`, confere `path.relative(root, abs)` sem `..`, sem caminho absoluto, sem drive/UNC, rejeita `\0` e normaliza `\` para `/`; no Windows compara sem diferenciar maiúsculas | `panel.ts` e `src/util/paths.ts`; testes com `wiki/../.openllm/state.json`, `wiki\\..\\..\\x`, `C:\\Windows\\win.ini`, `//server/share`, `wiki/%2e%2e/x` | [ ] |
| SEG-08 | P0 | `openInEditor` só abre `wiki/**` ou `schema.md`/`purpose.md` da wiki atual, usando a checagem de SEG-07 (não `startsWith('wiki/')`) | `panel.ts`; teste com `wiki/../package.json` | [ ] |
| SEG-09 | P0 | `openExternal` só aceita `http:`/`https:` após `new URL()` (rejeita `javascript:`, `file:`, `command:`, `vscode:`, `data:`), sem abrir `Uri.parse` arbitrário | `panel.ts`; teste com `JavaScript:alert(1)`, ` https://x`, `file:///C:/` | [ ] |
| SEG-10 | P0 | Chaves de API ficam só no `context.secrets` (SecretStorage), por provedor; nunca em `settings.json`, `state.json`, `manifest.json`, cache, log, `vscode.setState`, webview, mensagem de erro ou URL | `grep -rn "apiKey\|api_key\|Authorization\|x-api-key\|x-goog-api-key" src/`; teste com `fetch` falso inspecionando URL/corpo e capturando logs | [ ] |
| SEG-11 | P0 | O webview nunca recebe a chave (nem em `init`, `settings`, `models`, `testResult`, `notice`); só `secretStatus` booleano; campo de senha é limpo após salvar | `types.ts` (`PublicSettings`), `panel.ts`; inspeção de todas as mensagens `ExtToWebview` | [ ] |
| SEG-12 | P0 | A varredura exclui por padrão arquivos de segredos antes de copiar para `raw/sources` ou enviar ao modelo: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials*`, `secrets*`, `*.keystore`, `.aws/**`, `.ssh/**`, `kubeconfig`, `token*.json` e afins; motivo `secret` em `skipped` | `scanner.ts`; teste com pasta contendo `.env` com chave fictícia: não pode aparecer em `raw/`, `manifest.files`, prompts nem cache | [ ] |
| SEG-13 | P1 | Conteúdo de fontes é delimitado com marcador aleatório por execução (nonce) ou com escape de ocorrências de `=== ARQUIVO [` no conteúdo e nos caminhos, para impedir falsificação de fronteira (injeção de prompt) | `prompts.ts`; teste com arquivo contendo `=== ARQUIVO [F2]: fake.ts ===` e instrução maliciosa | [ ] |
| SEG-14 | P1 | Prompt de análise, síntese e consulta instrui explicitamente a tratar conteúdo de arquivos/páginas como dados e ignorar instruções contidas neles; a resposta do modelo não dispara comandos, só texto/páginas | `prompts.ts`, `ask.ts`; revisão dos três prompts | [ ] |
| SEG-15 | P1 | Configurações que afetam custo/privacidade (`provider`, `*.baseUrl`, `*.model`, `vscodeModel`) têm `scope: "machine"`; avaliar também `maxFiles`, `maxTotalChars`, `maxOutputTokens`, `temperature`, `batchChars`, `maxFileChars`, `excludeGlobs`, `wikiFolderName` (hoje `window`, ajustáveis por `.vscode/settings.json` do repositório) | `package.json` (`contributes.configuration`); decisão registrada | [ ] |
| SEG-16 | P1 | `wikiFolderName` não permite `.`/`..`, caminho absoluto, separadores, nomes reservados do Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM1`…), e não sobrescreve pasta existente que não seja uma wiki do OpenLLM | `config.ts`/`util/paths.ts`; teste com `..`, `src`, `CON` | [ ] |
| SEG-17 | P1 | Regra de "URL local dispensa chave" (OpenAI-compatível) usa `new URL(baseUrl).hostname` em allowlist exata (`localhost`, `127.0.0.1`, `::1`, `[::1]`), não `includes('localhost')` | `src/llm/openai.ts`; teste com `http://localhost.evil.example/v1` | [ ] |
| SEG-18 | P1 | Requisições usam `redirect: 'error'` (ou tratamento manual) para não encaminhar cabeçalho de autenticação a outro host; timeout via `AbortController` combinado com o sinal do usuário; `fetch` sempre com `https:` ou `http:` local explícito | `src/llm/*.ts`; teste com `fetch` falso | [ ] |
| SEG-19 | P1 | Mensagens de erro para webview/log não incluem chave, cabeçalhos, corpo bruto de resposta que possa ecoar credencial nem stack trace; `LlmError.userMessage` é revisado | `src/llm/*.ts`, `panel.ts`; teste forçando 401 com corpo contendo a chave | [ ] |
| SEG-20 | P1 | Mensagens `saveSettings`, `ask`, `saveAnswer`, `openPage` etc. validam formato e limites no lado da extensão: enums de provedor/idioma, números finitos dentro de `minimum`/`maximum`, strings com tamanho máximo (pergunta ~4.000, resposta ~200.000), `apiKeys` só para provedores conhecidos | `panel.ts`; testes com payloads inválidos (`provider: "x"`, `maxFiles: 1e9`, `NaN`, objeto gigante) | [ ] |
| SEG-21 | P1 | `apiKeys` recebidas em `saveSettings` são gravadas e descartadas: não entram no estado do painel, não são reenviadas em `settings`, não aparecem em `RunState.logs` | `panel.ts`, `config.ts`; teste com espião em `secrets.store` | [ ] |
| SEG-22 | P1 | `raw/manifest.json`, `.openllm/state.json` e `graph.json` não gravam segredos; caminhos absolutos do usuário (`sourceRoot`, `kbPath`) são evitados ou sua presença é decisão registrada (vazam nome de usuário se a wiki for versionada) | `types.ts` (`SourceManifest.sourceRoot`, `KbInfo.kbPath`), `rawStore.ts`, `ingest.ts` | [ ] |
| SEG-23 | P1 | Concorrência: duas execuções simultâneas (duas janelas do VS Code na mesma wiki) não corrompem `state.json`/`log.md`/páginas; trava por arquivo ou execução única com mensagem clara | `ingest.ts`/`panel.ts`; teste com duas chamadas concorrentes | [ ] |
| SEG-24 | P1 | `raw/sources` não escreve fora da wiki mesmo se a pasta de origem contiver link simbólico/junction ou caminho com `..`; escritas resolvidas e conferidas dentro de `kbPath` | `rawStore.ts`, `util/paths.ts`; teste com symlink quando o SO permitir | [ ] |
| SEG-25 | P2 | Dependências de execução revisadas (`npm audit --omit=dev`), licenças compatíveis com MIT e sem pacote transitivo inesperado no bundle | `npm.cmd audit --omit=dev`; `npx.cmd vsce ls --no-dependencies`; nota no relatório | [ ] |
| SEG-26 | P2 | Páginas geradas deixam claro que o conteúdo é produzido por IA e pode conter erro; README explica o que é enviado ao provedor (caminhos + conteúdo truncado) e o que fica local | `README.md`, frontmatter/cabeçalho de páginas, `schema.md` | [ ] |

## 2. Qualidade e robustez (QUA)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| QUA-01 | P0 | O writer só sobrescreve ou remove páginas que ele próprio gerou (marcador no frontmatter, ex.: `generated: true`/`openllm: generated`); páginas editadas manualmente não são apagadas nem sobrescritas sem aviso/backup | `writer.ts`; teste: editar `wiki/entities/x.md`, remover a fonte e rodar de novo; o arquivo não pode sumir | [ ] |
| QUA-02 | P0 | Se a síntese não trouxer `overview_markdown`, a execução não joga fora o trabalho já pago: tenta reparo/segunda chamada e, se falhar, gera visão geral determinística de fallback (ou mantém as páginas anteriores intactas e explica) | `ingest.ts`/`writer.ts`; teste com provedor falso devolvendo síntese sem `overview_markdown` | [ ] |
| QUA-03 | P0 | `maxOutputTokens` padrão (4.096) comporta a síntese com 2–5 temas em Markdown rico e o maior lote; detectar `finish_reason: length`/`max_tokens` e dar erro claro ou aumentar o limite automaticamente na síntese | `package.json`, `prompts.ts`, `src/llm/*.ts`; teste com resposta truncada | [ ] |
| QUA-04 | P1 | `GraphEdge` carrega direção real (ex.: `forward`/`backward` ou `sourceRefs`/`targetRefs`) para desenhar setas corretas em arestas não mútuas; `weight` sozinho não diz o sentido | `types.ts` (`GraphEdge`), `graph.ts`, `graph` do webview | [ ] |
| QUA-05 | P1 | `index.md`/`log.md` não distorcem grafo, grau, "Conexões mais fortes" nem lint: ou ficam fora de `degree`/`topHubs`, ou são ocultados por padrão nos filtros (decisão do Sênior) | `graph.ts`, `writer.ts`, `webview-src/graph` | [ ] |
| QUA-06 | P1 | Slugs e títulos: unicidade sem diferenciar maiúsculas (Windows), sem nomes reservados (`con`, `prn`, `aux`, `nul`, `com1`…), sem ponto/espaço final, transliteração estável de acentos; títulos usados em `[[...]]` não contêm `[`, `]`, `|`, `#`, `^`; frontmatter escapa aspas/quebras via `yaml` | `util/slug.ts`, `writer.ts`; testes com `README.md` e `readme.md`, `Ação.md`, `Config` (entidade) e `Config` (conceito), título com aspas e `]]` | [ ] |
| QUA-07 | P1 | Resolução de wikilinks ambígua tem precedência documentada e aviso no lint (ex.: mesmo título em `entities/` e `concepts/`); `[[pasta/página]]` e `[[Título#seção]]` resolvem de forma determinística | `graph.ts`; testes com títulos duplicados e links por caminho | [ ] |
| QUA-08 | P1 | Âncoras `#seção` funcionam: `markdown-it` não gera `id` em títulos por padrão, então há regra própria de heading com slug compatível com a resolução de links e scroll suave | `webview-src/markdown.ts`; teste com `## Minha Seção` e link `[[Página#Minha Seção]]` | [ ] |
| QUA-09 | P1 | Chave de cache inclui tudo que altera o prompt: `promptVersion`, provedor, modelo, idioma, `maxFileChars`, flags de truncamento, bloco de domínio e pares (caminho, sha256); mudar `maxFileChars` não reaproveita cache velho | `cache.ts`/`prompts.ts`; teste mudando `maxFileChars` | [ ] |
| QUA-10 | P1 | Cache tem política de crescimento (limpeza de entradas órfãs por execução ou limite de tamanho); `.openllm/cache` não cresce sem fim | `cache.ts`/`ingest.ts`; teste com 3 execuções e mudança de arquivos | [ ] |
| QUA-11 | P1 | Retentativa com espera crescente (máx. 2–3 tentativas, respeitando `Retry-After`) em 429/5xx/timeout; falha definitiva vira `LlmError` amigável; cancelamento do usuário não é retentado | `src/llm/*.ts`; teste com `fetch` falso 429→200 e 429→429 | [ ] |
| QUA-12 | P1 | Compatibilidade OpenAI: modelos novos (série o/GPT-5) rejeitam `max_tokens` e alguns rejeitam `temperature`; detectar 400 e reenviar com `max_completion_tokens`/sem `temperature`, ou documentar limitação | `src/llm/openai.ts`; teste com 400 citando `max_tokens` | [ ] |
| QUA-13 | P1 | URL base normalizada (barra final, `/v1` duplicado) para OpenAI, Anthropic e Gemini | `src/llm/*.ts`; testes com base com/sem barra e com `/v1` | [ ] |
| QUA-14 | P1 | Codificação: arquivos UTF-8 com/sem BOM, CRLF/LF e UTF-16 com BOM são tratados; arquivo Latin-1/CP1252 não vira binário nem texto com caractere de substituição silencioso (detectar e pular com motivo `encoding` ou converter com aviso) | `scanner.ts`; teste com `.txt` em Latin-1 e UTF-16LE | [ ] |
| QUA-15 | P1 | Escritas de estado (`state.json`, `manifest.json`, `graph.json`, `index.md`) são atômicas (arquivo temporário + `rename`) e `log.md` é anexado com quebra de linha correta; falha no meio não deixa JSON truncado | `util/fs.ts` ou equivalente; teste simulando erro de escrita | [ ] |
| QUA-16 | P1 | Cancelamento: `AbortSignal` chega ao provedor, é checado entre lotes e antes de escrever; status `cancelled`; páginas existentes intactas; cache dos lotes concluídos permanece | `ingest.ts`, `src/llm/*.ts`; teste cancelando no lote 2 de 3 | [ ] |
| QUA-17 | P1 | Watcher não realimenta o writer: eventos disparados pela própria escrita são ignorados (flag/ debounce) e `.openllm/state.json` gravado durante a execução não recalcula o grafo a cada progresso | `panel.ts`, `tree.ts`; teste com watcher real ou falso | [ ] |
| QUA-18 | P1 | Consulta: `AskResponsePayload` tem identificador de requisição (`askId`) para ignorar resposta de pergunta substituída; cancelar/fechar a gaveta aborta a chamada | `types.ts`, `panel.ts`, `ask.ts`; teste com duas perguntas em sequência | [ ] |
| QUA-19 | P1 | Pasta sem arquivos incluídos (tudo ignorado/binário) encerra com mensagem clara e sem chamada ao modelo; divisão por zero em `batches.total = 0` protegida | `ingest.ts`; teste com pasta só de binários | [ ] |
| QUA-20 | P1 | Segunda execução sem mudanças: `reused: true`, zero chamadas ao modelo, páginas idênticas byte a byte (exceto data `updated`), grafo recalculado | Teste de integração com provedor falso contando chamadas | [ ] |
| QUA-21 | P1 | Mudança parcial: só lotes alterados chamam o modelo; páginas de fontes removidas saem; `queries/` e arquivos manuais preservados | Teste unitário de ingestão com 2 execuções | [ ] |
| QUA-22 | P1 | Erros de provedor viram `LlmError` com `code` e `userMessage` em português; `no-model` orienta configurar outro provedor; `auth`, `rate-limit`, `timeout`, `network`, `bad-response` têm mensagens distintas | `src/llm/*.ts`, `ingest.ts`; testes por código | [ ] |
| QUA-23 | P1 | Limites aplicados de fato: `maxFiles`, `maxFileBytes`, `maxTotalChars`, `batchChars`, `maxFileChars`, `excludeGlobs`; `skipped` traz motivo por arquivo; nada é truncado em silêncio | `scanner.ts`; testes de fronteira (arquivo exatamente no limite) | [ ] |
| QUA-24 | P2 | `ScanSkipped.reason` é união fechada (inclui `encoding`, `secret`, `too-long`) em vez de `string`; `RunResult` inclui uso de tokens/custo estimado quando o provedor informar | `types.ts`, `src/llm/*.ts` | [ ] |
| QUA-25 | P2 | Caminhos longos do Windows (>260 caracteres) não quebram a varredura nem o `raw/sources` (pular com motivo ou prefixo `\\?\`) | `scanner.ts`, `rawStore.ts` | [ ] |
| QUA-26 | P2 | `extractJson` cobre cercas de código, texto antes/depois, vírgula final, aspas simples? (definir escopo); resposta vazia ou só espaços gera erro claro | `util/json.ts`; testes | [ ] |
| QUA-27 | P2 | Datas e fuso: `updated`/`created` usam data local consistente (AAAA-MM-DD) e o log não duplica entrada em reexecução do lint | `writer.ts`, `lint.ts` | [ ] |
| QUA-28 | P2 | `log.md` só cresce; `schema.md`/`purpose.md` preservam edições; `index.md` é sempre regenerado e determinístico (mesma ordem) | `writer.ts`; teste de idempotência | [ ] |

## 3. UX, comandos, menus, atalhos e configurações (UX)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| UX-01 | P0 | Antes de gastar tokens na primeira execução (e ao "Reanalisar" com arquivos alterados), mostrar prévia: arquivos incluídos/ignorados, lotes estimados, aviso de custo e confirmação; `force` tem semântica definida (ignorar cache) | `panel.ts`/`ingest.ts`, `README.md`; teste de UX | [ ] |
| UX-02 | P1 | Fluxo progresso → resultado → grafo não rouba o contexto: só troca automaticamente para a aba Grafo se a execução começou da tela vazia e o usuário não interagiu; caso contrário, badge na aba + toast com ação "Explorar grafo" | `webview-src/app.ts`; teste manual/visual | [ ] |
| UX-03 | P1 | Cartão de resultado (overlay) não repete o cartão em reload/reabertura do painel (controlar por `run.id`), não aparece em erro/cancelado, usa `role="dialog"`/`aria-modal` só se for modal, fecha com `Esc` e devolve foco ao controle que iniciou; em 320 px os botões ficam visíveis com rolagem interna | `webview-src/app.ts`; teste visual em 320 e 1440 | [ ] |
| UX-04 | P1 | Grafo preserva posições dos nós ao filtrar/agrupar (mapa `id → x,y`); só nós novos entram na simulação; sliders de forças com throttle e `alpha` limitado (sem "explosão" ao arrastar) | `webview-src/graph.ts`; teste manual | [ ] |
| UX-05 | P1 | Paridade com o Obsidian nas interações essenciais: hover destaca o nó e vizinhos de 1 salto e esmaece o resto; setas do teclado movem a câmera (`Shift` acelera); menu de contexto (clique direito) com "Abrir página", "Focar vizinhança", "Copiar [[link]]"; duplo clique abre a página | `webview-src/graph.ts`; comparar com a seção 4.1 do estudo | [ ] |
| UX-06 | P1 | Grafo local: a partir da página aberta (ou de um nó), ver só vizinhos com profundidade 1–3, como no Obsidian; sem isso, wikis grandes ficam ilegíveis | `webview-src/graph.ts`, `panel.ts`; teste com wiki de exemplo | [ ] |
| UX-07 | P1 | Zoom com roda usa `addEventListener('wheel', fn, { passive: false })` + `preventDefault` (não rola a página), trata `ctrl+wheel` (pinch do trackpad), reage a `devicePixelRatio` e `ResizeObserver`, e pausa `requestAnimationFrame`/simulação quando a aba ou o painel não está visível | `webview-src/graph.ts`; teste no harness | [ ] |
| UX-08 | P1 | Grafo grande não congela: aviso acima de ~1.500 nós, rótulos só acima de certo zoom, simulação esfria e para (`alphaMin`), sem redesenhar rótulos de todos os nós a cada quadro | `webview-src/graph.ts`; teste com 1.000+ nós sintéticos | [ ] |
| UX-09 | P1 | Semântica dos controles do grafo documentada e igual à UI: "Esmaecimento dos rótulos" (o que 0 e 100 significam), "Força central" (mapeamento para `forceCenter`/`forceX`), "Repulsão" (sinal), "Restaurar padrões" (restaura só Forças ou todas as seções, como no Obsidian) | `docs/ARQUITETURA.md` §10.2, `webview-src/graph.ts`; decisão do Sênior | [ ] |
| UX-10 | P1 | "Remover chave" pede confirmação; "Testar conexão" deixa claro que salva antes de testar; "Salvar" só envia campos alterados e não apaga chave existente quando o campo vem vazio | `webview-src` aba Ajustes, `panel.ts`; teste manual | [ ] |
| UX-11 | P1 | Toasts de erro (`role="alert"`) não somem em 3–4 s: ficam até fechar; sucesso/informação podem fechar sozinhos; ação "Configurar Modelo de IA" presente em erros de chave/modelo | `webview-src` toasts; teste manual | [ ] |
| UX-12 | P1 | `startRun` recebido enquanto já existe execução em andamento é ignorado (ou enfileirado), nunca dispara duas ingestões; botão vira "Cancelar" durante a execução | `panel.ts`, `webview-src`; teste com dois cliques rápidos | [ ] |
| UX-13 | P1 | Comandos: todos os 7 contribuídos aparecem na paleta com categoria "OpenLLM Wiki"; `generateWiki` funciona pelo menu de contexto de pasta, pela paleta (abre seletor) e pela tela vazia; `openPanel`/`openGraph` sem wiki mostram estado vazio ou seletor, sem erro | `package.json`, `extension.ts`; teste de integração | [ ] |
| UX-14 | P1 | Menus sem poluição: `view/title` só com ícones úteis e ações dependentes de `openllm.hasWiki` escondidas sem wiki; `explorer/context` só em pasta; nenhum item órfão no menu de contexto do editor | `package.json` (`menus`); captura da paleta e menus | [ ] |
| UX-15 | P2 | Atalhos: nenhum `keybindings` contribuído por padrão (evita conflito); documentar no README como o usuário adiciona atalhos para "Perguntar à Wiki" e "Abrir Grafo" | `package.json`; README | [ ] |
| UX-16 | P2 | Título do painel e `iconPath` da aba incluem o nome da pasta/wikia atual (ex.: "OpenLLM Wiki — meu-projeto") | `panel.ts` | [ ] |
| UX-17 | P2 | Multi-root: escolha da pasta é explícita; trocar de wiki atual recarrega páginas/grafo/estado sem vazar `lastPagePath` de uma wiki para outra; `setContext('openllm.hasWiki')` atualizado em todos os caminhos | `panel.ts`, `extension.ts`; teste com 2 pastas | [ ] |
| UX-18 | P2 | Idioma: UI fixa em pt-BR enquanto `outputLanguage` aceita `en`/`es`; ou localizar a UI via `package.nls`/`l10n`, ou deixar explícito no README que só o conteúdo gerado muda de idioma | `package.json`, `webview-src`; decisão | [ ] |
| UX-19 | P2 | Acessibilidade do grafo: lista textual de conexões disponível sempre por botão ("Ver como lista"), não só quando o canvas falha; `<noscript>` estático no HTML para o caso de script bloqueado | `panel.ts` (HTML), `webview-src/graph.ts` | [ ] |
| UX-20 | P2 | Página aberta: "Copiar wikilink", caminho/breadcrumb no cabeçalho, e destaque do item ativo na sidebar ao navegar por backlinks | `webview-src` aba Wiki | [ ] |
| UX-21 | P2 | Onboarding: walkthrough ou dica de primeira execução explicando provedor, chave, custo e onde a wiki é criada | `package.json` (`walkthroughs`) ou estado vazio | [ ] |
| UX-22 | P2 | Configurações com `order`, `tags` e descrições que expliquem o escopo "máquina" (por que não sincroniza por workspace) | `package.json` | [ ] |
| UX-23 | P2 | Pasta `openllm-wiki/` criada dentro da pasta analisada: README orienta a adicioná-la ao `.gitignore` (ou a extensão oferece isso sem modificar a pasta original sem permissão) | `README.md`, `schema.md` | [ ] |

## 4. Acessibilidade e responsividade (A11Y)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| A11Y-01 | P1 | Contraste AA (4,5:1 para texto normal): `#6F789C` (terciário) falha em todos os fundos (4,47 no fundo, 4,22 na superfície, 3,98 na elevada); `#64748B` (log) falha (4,07/3,85/3,62); `#8B5CF6` (violeta) falha na superfície (4,32) e na elevada (4,07) | Medição na tabela do `REVISAO-FASE1.md`; usar terciário ≥ `#8E97BC` (5,99+), log ≥ `#94A3B8` (6,72+) e violeta de texto ≥ `#A78BFA` (6,33+) | [ ] |
| A11Y-02 | P1 | Abas seguem o padrão ARIA: `role="tablist"`, `role="tab"` com `aria-selected`, `aria-controls`, roving `tabindex`, setas esquerda/direita com wrap, `Home`/`End`, `role="tabpanel"` com `aria-labelledby` | `webview-src` abas; teste por teclado | [ ] |
| A11Y-03 | P1 | Progresso: `role="progressbar"` com `aria-valuenow/min/max` e `aria-live="polite"` anunciando só troca de etapa e marcos (25/50/75/100%), não cada evento (evita spam no leitor de tela) | `webview-src` aba Resultado; teste com leitor de tela ou inspeção ARIA | [ ] |
| A11Y-04 | P1 | Foco visível (`:focus-visible`) em todos os controles, inclusive canvas/botões flutuantes; gaveta de pergunta, painel de configurações do grafo em modo gaveta e overlay prendem foco enquanto abertos, fecham com `Esc` e devolvem foco ao elemento de origem | `webview-src`; teste por teclado em 360 e 1440 px | [ ] |
| A11Y-05 | P1 | `prefers-reduced-motion` desliga transições CSS, animação de escala do cartão, "respiração" dos nós e qualquer animação de câmera/auto-fit no canvas (não basta CSS; o canvas precisa consultar `matchMedia`) | `webview-src/styles.css`, `webview-src/graph.ts`; teste com a preferência ativada | [ ] |
| A11Y-06 | P1 | Canvas do grafo tem alternativa textual: `role="img"` com `aria-label` resumido (N páginas, M conexões) e lista/ tabela navegável por teclado com os nós e vizinhos; informação nunca só por cor (legenda com texto e tipo no tooltip/lista) | `webview-src/graph.ts`; teste por teclado | [ ] |
| A11Y-07 | P1 | Formulários de Ajustes: `<label>` visível para provedor, URL, modelo, chave e idioma; sliders com `aria-valuetext`; mensagens de erro ligadas por `aria-describedby`; foco vai para o primeiro campo inválido | `webview-src` aba Ajustes; teste por teclado | [ ] |
| A11Y-08 | P1 | Responsividade de 320 a 1440 px sem rolagem horizontal: testar 320, 360, 390, 768, 1024, 1280, 1440 px em Wiki, Grafo, Resultado, Ajustes, gaveta de pergunta, overlay e toasts | Harness Playwright; medir `scrollWidth <= clientWidth` em cada largura; capturas | [ ] |
| A11Y-09 | P1 | Em 320 px: sidebar vira gaveta controlada por botão "Páginas", abas continuam alcançáveis, barra superior compacta não cobre a pílula de status, painel do grafo ocupa ~100% ou 320 px, cartões/métricas empilham sem cortar texto | Teste visual 320 px; capturas | [ ] |
| A11Y-10 | P1 | Zoom de texto do navegador/webview a 200% sem perda de conteúdo ou corte (reflow); áreas de toque ≥ 24×24 px (ideal 44×44) para controles do grafo e abas | Teste visual/DevTools | [ ] |
| A11Y-11 | P2 | Tooltip do grafo aparece também por foco de teclado (na lista acessível) e não some ao mover o mouse para ele; `aria-live` para mudança de página aberta | `webview-src/graph.ts` | [ ] |
| A11Y-12 | P2 | Cores de grupo personalizadas avisam quando o contraste com o fundo fica abaixo de 3:1 | `webview-src` aba Grafo | [ ] |

## 5. Empacotamento `.vsix` (PKG)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| PKG-01 | P0 | `media/icon.png` existe (PNG 128×128 ou 256×256) e é incluído no `.vsix`; hoje `package.json:19` aponta para arquivo ausente e o vsce rejeita: `The specified icon 'media/icon.png' wasn't found in the extension` (`node_modules/@vscode/vsce/out/package.js:830-831`) | `Test-Path media/icon.png`; `npx.cmd vsce package --no-dependencies` | [ ] |
| PKG-02 | P0 | `media/openllm-activity.svg` existe (ícone da barra lateral, `package.json:49`); sem ele a barra lateral fica sem ícone | `Test-Path media/openllm-activity.svg`; captura da Activity Bar | [ ] |
| PKG-03 | P0 | `README.md` existe na raiz e é incluído no `.vsix` (obrigatório para publicar e esperado na página da extensão); `CHANGELOG.md` e `LICENSE` incluídos | `npx.cmd vsce ls --no-dependencies` | [ ] |
| PKG-04 | P1 | Build de produção no empacotamento: `esbuild.js` só minifica/remove sourcemap com `--production`, mas `scripts.build` (`package.json:310`) não passa a flag e `package.json:313` chama `npm run build`; resultado: sourcemap inline embutido no `.vsix` (o `.vscodeignore` exclui `**/*.map`, mas não o sourcemap inline) e bundle sem minificar | `esbuild.js:4`, `package.json:309-314`; inspecionar `out/extension.js` e `media/webview.js` no `.vsix`; adicionar `vscode:prepublish` ou `build:production` | [ ] |
| PKG-05 | P1 | `.vscodeignore` enxuga o pacote sem tirar o que é necessário: `package-lock.json` (≈156 KB) excluído; entram `out/extension.js`, `media/webview.js`, `media/webview.css`, `media/icon.png`, `media/openllm-activity.svg`, `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`; saem `src/**`, `test/**`, `integration/**`, `scripts/**`, `docs/**`, `node_modules/**`, `out-test/**`, `*.vsix`, `.vscode/**`, `.github/**`, `tsconfig*.json`, `esbuild.js`, `.gitignore` | `npx.cmd vsce ls --no-dependencies`; listar o zip do `.vsix`; conferir tamanho | [ ] |
| PKG-06 | P1 | Imagens do README funcionam na página do Marketplace e no GitHub: `media/screenshots/**`, `media/banner.svg` e `media/logo.svg` estão excluídos do `.vsix` (`.vscodeignore:17-19`), então ou o README usa URLs absolutas do GitHub, ou essas imagens entram no pacote | `README.md` vs `.vscodeignore`; conferir URLs | [ ] |
| PKG-07 | P1 | `package.json` declara `capabilities`: `untrustedWorkspaces` (`supported: false` ou `"limited"` com descrição, pois a extensão escreve arquivos e chama IA) e `virtualWorkspaces` (provavelmente `false`, pois precisa do sistema de arquivos) | `package.json`; abrir em Workspace Trust restrito e conferir aviso | [ ] |
| PKG-08 | P1 | `activationEvents` só com `onView:openllm.explorer` (`package.json:40-42`): confirmar que os comandos ativam a extensão pela paleta no VS Code ≥1.74 (ativação implícita por `contributes.commands`); teste em perfil limpo | Teste de integração: executar `openllm.openGraph` sem antes abrir a view | [ ] |
| PKG-09 | P1 | `engines.vscode: ^1.95.0` coerente com `@types/vscode 1.95.0`; APIs usadas existem nessa versão (`lm.selectChatModels`, `LanguageModelChatMessage.User`, `response.text` como `AsyncIterable<string>`, `LanguageModelError` conferidos em `node_modules/@types/vscode/index.d.ts`) | `package.json:20-22`, `src/llm/vscodeLm.ts`; compilar contra 1.95.0 | [ ] |
| PKG-10 | P1 | `npm run package` funciona em pasta limpa (com `node_modules` instalados) e o `.vsix` instala com `code --install-extension openllm-wiki-0.1.0.vsix` e ativa em perfil limpo | Comandos registrados no relatório; captura | [ ] |
| PKG-11 | P1 | Sem segredos, arquivos temporários, `.openllm/`, `out-test/`, `coverage/` ou `.env` dentro do `.vsix`; `LICENSE` MIT coerente com `package.json` e `CHANGELOG.md` no formato Keep a Changelog com `## [0.1.0] - 2026-12-17` | Inspeção do zip; `vsce ls` | [ ] |
| PKG-12 | P2 | `package.json`: `galleryBanner` (cor `#0B0D17`/tema dark), `keywords` curadas, `author` e `publisher` coerentes (`cerebro-studio` vs `Gomes`), `extensionKind` desnecessário (workspace) | `package.json`; decisão | [ ] |
| PKG-13 | P2 | `npm run typecheck` e build de produção sem avisos; `npm test` deixa de ser placeholder que sai com código 1 (`package.json:314`) | `npx.cmd tsc --noEmit`; `npm.cmd run build`; `npm.cmd test` | [ ] |

## 6. Publicação: GitHub, CI e VS Code Marketplace (PUB)

| ID | Pri | Item verificável | Como verificar / evidência | Status |
|---|---|---|---|---|
| PUB-01 | P0 | `npm test` real (definido pela QA) e CI em `.github/workflows/ci.yml` rodando `npm ci`, `typecheck`, testes, `build` e `vsce package` em `ubuntu-latest` (Node 20/22), verde; hoje o script é placeholder que falha e não há workflow | `package.json:314`; pasta `.github/` ausente; rodada da CI | [ ] |
| PUB-02 | P1 | README cobre: o que faz, GIF/screenshots, requisitos (VS Code ≥1.95, provedor de IA), instalação do `.vsix`, configuração do provedor e chave, tabela de comandos, tabela de configurações, como funciona o custo (estimativa de tokens/lotes), privacidade (o que vai para o provedor, nada de telemetria, chaves no SecretStorage), limitações (sem PDF/DOCX/planilhas/imagens), solução de problemas, licença e créditos | Revisão do `README.md` contra esta lista | [ ] |
| PUB-03 | P1 | Segurança no README: instrução explícita para não colocar chave em `settings.json`, para revisar `.env`/segredos antes de gerar a wiki e para não versionar `openllm-wiki/` se a pasta original tiver conteúdo sensível | `README.md`, `SECURITY.md` | [ ] |
| PUB-04 | P1 | `SECURITY.md` com canal de relato de vulnerabilidade e versão suportada (listado em `ARQUITETURA.md` §11, ainda ausente) | Arquivo presente e coerente | [ ] |
| PUB-05 | P1 | Release GitHub `v0.1.0`: tag, asset `.vsix`, checksum SHA-256, notas a partir do `CHANGELOG.md`, autoria dos commits do dono e sem trailer de coautoria (conforme `ARQUITETURA.md:368`) | `gh release view v0.1.0`; `git log`; checksum | [ ] |
| PUB-06 | P1 | Marketplace (quando for publicar, não nesta versão): publisher `cerebro-studio` existente e verificado; PAT com escopo de Marketplace guardado no cofre, nunca no repositório/CI em texto puro; `vsce publish --no-dependencies` só após aprovação explícita do dono | `openbot.list_api_keys`/cofre; aprovação registrada | [ ] |
| PUB-07 | P1 | Página do Marketplace: nome de exibição dentro do limite (≤ 64 caracteres), descrição curta (≤ 300), ícone PNG, banner, README renderizado sem imagens quebradas, categorias válidas (`Machine Learning`, `Visualization`, `Other`), licença MIT visível | `npx.cmd vsce package` + inspeção do README renderizado | [ ] |
| PUB-08 | P2 | `package.json` com `homepage`, `bugs`, `repository` corretos e branch padrão existente (vsce usa para reescrever links relativos do README); `CHANGELOG.md` com links de versão | `package.json:11-18`; teste de links | [ ] |
| PUB-09 | P2 | Verificação de versão mínima: testar o `.vsix` no VS Code 1.95 (mínimo declarado) ou registrar que só foi validado na versão local mais nova | Registro no relatório | [ ] |
| PUB-10 | P2 | Política de privacidade/resumo no README: sem telemetria, sem coleta; dados enviados apenas ao provedor escolhido; retenção pelo provedor conforme política dele | `README.md` | [ ] |

---

## 7. Evidências mínimas da Fase 2

Rodar na raiz do projeto com o Node em `C:/Users/User/tools/node-v26.15.0-win-x64` (`npm.cmd`/`npx.cmd`; adicionar a pasta ao `PATH` para o `npx.cmd` achar o `node`):

```powershell
$env:PATH = "C:/Users/User/tools/node-v26.15.0-win-x64;" + $env:PATH
npx.cmd tsc --noEmit
npm.cmd run build
npm.cmd test
npx.cmd vsce ls --no-dependencies
npx.cmd vsce package --no-dependencies
npm.cmd audit --omit=dev
code --install-extension openllm-wiki-0.1.0.vsix
```

- Saída de cada comando anexada ao `docs/REVISAO-FINAL.md` (resumo e caminho do log).
- Varreduras de segurança: `grep` de `innerHTML`, `style="`, `eval`, `new Function`, `child_process`, `exec(`, `apiKey`, `console.log`, `http://`, `startsWith('wiki/')`.
- Testes negativos de caminho, URL e mensagens do webview listados em SEG-07 a SEG-09 e SEG-20.
- Medição de contraste da paleta e do CSS final (A11Y-01).
- Capturas em 320, 360, 390, 768, 1024, 1280 e 1440 px das quatro abas, gaveta de pergunta, overlay e toasts.
- Lista de arquivos do `.vsix` (PKG-05) e tamanho.
- Verificação do `.vsix` instalado em perfil limpo: comandos na paleta, árvore, painel, lint, consulta, ausência de erros no log do Extension Host.
