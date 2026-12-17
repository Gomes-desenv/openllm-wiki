# Revisão antecipada — Fase 1

> **OpenLLM Wiki · documentação** — [Início](../README.md) · [Índice](README.md) · [Arquitetura](ARQUITETURA.md) · [Estudo](ESTUDO-LLM-WIKI.md) · [QA](PLANO-QA.md) · [Testes](TESTES.md) · [Checklist de revisão](REVISAO-CHECKLIST.md) · [Revisão Fase 1](REVISAO-FASE1.md)

**Data:** 17/12/2026 · **Revisor:** Revisor Extensão VS Code · **Alvo:** OpenLLM Wiki v0.1.0 (em construção)
**Companheiro:** `docs/REVISAO-CHECKLIST.md` (itens verificáveis por prioridade; este relatório aponta o que já dá para antecipar).

> **Registro histórico:** esta revisão foi feita antes da implementação da Fase 2. Os achados abaixo descrevem aquele estágio e não são uma avaliação final da versão atual; consulte a arquitetura, o plano de QA e os testes para o estado documentado do produto.

## 0. Escopo, método e parecer antecipado

**Lido:** `docs/ESTUDO-LLM-WIKI.md`, `docs/ARQUITETURA.md`, `package.json`, `src/types.ts`, `src/webview-src/main.ts` e `styles.css` (placeholders), `esbuild.js`, `tsconfig.json`, `.vscodeignore`, `.gitignore`, `CHANGELOG.md`, `LICENSE`, `.vscode/*`.
**Conferido no ambiente:** `npx.cmd tsc --noEmit` sai com código 0 e cobre `src/types.ts` e `src/webview-src/main.ts` (com `node` no `PATH`); `node_modules/@types/vscode` é 1.95.0; `@vscode/vsce` presente. **Ainda não existem** `src/extension.ts`, `src/config.ts`, `src/panel.ts`, `src/tree.ts`, `README.md`, `SECURITY.md`, `media/`, `test/`, `integration/`, `scripts/`, `.github/` — normal na Fase 1, mas significa que quase tudo de código fica para a Fase 2.

**Parecer antecipado:** a base é sólida (estudo bom, arquitetura clara, contratos tipados, foco certo em SecretStorage, CSP e cache), mas há **riscos P0 que precisam de decisão antes de o Dev fechar o pipeline**: segredos do usuário podem ser copiados para `raw/sources` e enviados ao provedor (`.env` e afins não estão na lista de exclusão), o writer pode apagar páginas editadas à mão, a falha de síntese pode jogar fora uma execução já paga, o `vsce package` falha hoje por falta do ícone, e a validação de caminho por prefixo `wiki/` é contornável. No grafo, o que está especificado cobre o essencial do Obsidian, mas faltam direção real nas arestas, grafo local, teclado, destaque de vizinhança explícito e uma alternativa acessível que não dependa de falha do canvas.

---

## 1. Achados antecipados por prioridade

### P0 — bloqueantes

| # | Achado | Evidência | Correção sugerida |
|---|---|---|---|
| P0-1 | **Segredos da pasta analisada são copiados e enviados ao modelo.** A lista de exclusão da varredura não cita `.env*`, chaves privadas, `.npmrc`, `.netrc`, `credentials*`, `.aws/**`, `.ssh/**` etc. O texto integral (até 512 KB por arquivo) vai para `raw/sources/` e para o prompt; a wiki pode ser versionada. | `ARQUITETURA.md:109-112`; `ESTUDO-LLM-WIKI.md:105` (só fala das chaves da extensão) | Excluir por padrão arquivos de segredo com motivo `secret` em `skipped`; nunca copiar para `raw/`; avisar no resultado quantos foram ignorados. Teste com `.env` fictício. |
| P0-2 | **Writer pode apagar/sobrescrever páginas editadas manualmente.** A especificação manda remover páginas antigas de `entities/`, `concepts/`, `synthesis/` e regenerar `overview.md` sem distinguir o que foi gerado do que o usuário editou. | `ARQUITETURA.md:163`, `ARQUITETURA.md:146` | Marcar páginas geradas no frontmatter (`generated: true`); só apagar/sobrescrever com o marcador; se editada, preservar (ou backup `.bak` + aviso). Página manual com mesmo slug nunca é sobrescrita. |
| P0-3 | **Síntese sem `overview_markdown` derruba a execução inteira** depois de todos os lotes pagos, e o padrão de `maxOutputTokens` (4.096) é baixo para 2–5 temas em Markdown rico; JSON truncado por limite vira erro. | `ARQUITETURA.md:146`; `package.json:246-253` | Aumentar o limite na síntese (ex.: 8.192–16.384, dinâmico) e detectar `finish_reason: length`; dar erro claro e tentar reparo/segunda chamada; fallback de visão geral determinística (key findings + hubs) em vez de falhar tudo. |
| P0-4 | **`vsce package` falha hoje:** `icon` aponta para `media/icon.png`, que não existe; o vsce rejeita com `The specified icon 'media/icon.png' wasn't found in the extension`. `media/openllm-activity.svg` (ícone da Activity Bar) também falta. | `package.json:19`, `package.json:49`; `node_modules/@vscode/vsce/out/package.js:830-831` | Criar `media/icon.png` (128×128 ou 256×256, PNG) e `media/openllm-activity.svg`; validar com `vsce package`. |
| P0-5 | **Validação de caminho por prefixo `wiki/` é contornável.** `startsWith('wiki/')` aceita `wiki/../.openllm/state.json`, `wiki\..\..\x` (Windows) e caminho absoluto; a checagem precisa ser por caminho resolvido. | `ARQUITETURA.md:268` (openInEditor), `ARQUITETURA.md:187` (caminhos do webview) | `path.resolve` + `path.relative(root, abs)` sem `..`, sem absoluto, sem `\0`, normalizar `\` e comparar sem caixa no Windows; testes negativos (SEG-07/08 do checklist). |
| P0-6 | **XSS no webview depende de disciplina não verificável em contrato:** títulos, resumos, tooltips, chips de fontes, backlogs e descobertas vêm de arquivos/modelo; se algum for montado com `innerHTML`, executa na origem do webview. Regras próprias de link/imagem no `markdown-it` precisam reusar `validateLink`. | `ARQUITETURA.md:186`, `ARQUITETURA.md:307`, `ARQUITETURA.md:313`; `ESTUDO-LLM-WIKI.md:186` | Proibir `innerHTML` com dado não literal; texto sempre por `textContent`/`createElement`; teste com payloads em título, resumo, tag e wikilink; `html: false` + `md.validateLink`. |

### P1 — importantes

| # | Achado | Evidência | Correção sugerida |
|---|---|---|---|
| P1-1 | **`GraphEdge` não tem direção real.** `weight` soma ida e volta e `mutual` é booleano; a opção "Setas" não consegue dizer quem aponta para quem quando `weight > 1` ou quando só um lado tem múltiplas referências. | `src/types.ts:57-65`; `ARQUITETURA.md:154`, `ARQUITETURA.md:317` | Adicionar `forward`/`backward` (ou `sourceRefs`/`targetRefs`) ao contrato; desenhar seta no sentido certo. |
| P1-2 | **`index.md` vira o hub eterno do grafo.** Ele linka todas as páginas e entra como nó; `degree`, "Conexões mais fortes" (`topHubs`) e o tamanho dos nós ficam dominados por ele. `log.md` idem quando cresce. | `ARQUITETURA.md:155`, `ARQUITETURA.md:213`, `ARQUITETURA.md:324` | Excluir `index`/`log` do cálculo de grau e de `topHubs`; nos filtros do grafo, ocultá-los por padrão (toggle para mostrar). |
| P1-3 | **Custo e tempo podem explodir sem o usuário perceber.** 300 arquivos × até 24.000 caracteres, lotes de 48.000 → ~150 chamadas ao modelo numa pasta média; a UI não mostra estimativa antes de gastar. | `package.json:254-289`, `ARQUITETURA.md:127` | Prévia antes de gerar/reanalisar com arquivos incluídos, lotes e estimativa de tokens/custo; confirmar; `force` com semântica definida; mostrar uso real quando o provedor informar. |
| P1-4 | **Configurações de custo e de pasta são `scope: "window"`.** Um `.vscode/settings.json` de repositório pode elevar `maxFiles`/`maxTotalChars`/`maxOutputTokens` (custo) ou mudar `wikiFolderName` para `src`, poluindo a pasta analisada. `excludeGlobs` também é `window`. | `package.json:238-305` | Mover para `machine` (ou limitar por código) tudo que afeta custo/onde escreve; validar `wikiFolderName` contra `.`/`..`, nomes reservados e pastas existentes que não sejam wiki. |
| P1-5 | **Delimitador de fonte fixo é falsificável.** Um arquivo contendo `=== ARQUIVO [F2]: fake.ts ===` pode simular outra fronteira no prompt (injeção de prompt). | `ARQUITETURA.md:135`; `ESTUDO-LLM-WIKI.md:106` | Marcador aleatório por execução (nonce) ou escape das ocorrências no conteúdo e nos caminhos; teste com arquivo malicioso. |
| P1-6 | **Build de empacotamento não é de produção.** `esbuild.js` só minifica/remove sourcemap com `--production`, mas `npm run package` chama `npm run build`, que não passa a flag; o sourcemap inline fica embutido no `.vsix`. | `esbuild.js:4`, `package.json:310-313` | `vscode:prepublish` com `node esbuild.js --production` (ou script `build:production`); conferir que não há `sourceMappingURL` no `.vsix`. |
| P1-7 | **Sem `capabilities` no manifesto.** A extensão escreve arquivos e chama IA; sem declarar `untrustedWorkspaces`/`virtualWorkspaces`, o comportamento em Workspace Trust restrito e em workspaces virtuais fica indefinido. | `package.json` (ausente) | `capabilities.untrustedWorkspaces.supported: false` (ou `"limited"` com descrição) e `virtualWorkspaces: false`; testar. |
| P1-8 | **README, `SECURITY.md` e CI ausentes.** `npm test` é placeholder que sai com código 1; não há `.github/workflows`. A definição de pronto fala em CI verde e release com `.vsix`. | `package.json:314`; `.github/` ausente; `ARQUITETURA.md:361-368` | QA define os scripts de teste; CI roda `npm ci`, typecheck, testes, build e `vsce package`; README e `SECURITY.md` antes da release. |
| P1-9 | **Semântica dos controles do grafo não fechada.** "Esmaecimento dos rótulos" (0–100) não diz se é opacidade mínima em zoom baixo (como o *text fade threshold* do Obsidian) ou opacidade fixa; "Força central" não diz como vira `forceCenter`/`forceX`; "Restaurar padrões" não diz se restaura só Forças ou todas as seções (no Obsidian restaura o painel todo). | `ARQUITETURA.md:314-318`; `ESTUDO-LLM-WIKI.md:129-131` | Fixar no documento: esmaecimento = limiar de zoom em que rótulos somem; centro = `forceX/forceY` com força 0–1; restaurar = todas as seções; escrever testes de mapeamento. |
| P1-10 | **Contraste insuficiente em cores da paleta usadas como texto.** Medido: `#6F789C` terciário = 4,47 no fundo, 4,22 na superfície, 3,98 na elevada (AA pede 4,5); `#64748B` log = 4,07/3,85/3,62; `#8B5CF6` violeta = 4,32/4,07 na superfície/elevada. | `ARQUITETURA.md:279-281`; cálculo WCAG 2.x | Texto terciário ≥ `#8E97BC` (5,99+); log ≥ `#94A3B8` (6,72+); violeta de texto ≥ `#A78BFA` (6,33+); cores puras ficam para nós/bordas/ícones. |
| P1-11 | **Concorrência e escrita não atômica.** Nada impede duas execuções na mesma wiki (duas janelas) nem protege `state.json`/`manifest.json`/`graph.json` contra escrita parcial em crash; `log.md` pode receber entradas embaralhadas. | `ARQUITETURA.md:159-165`, `ARQUITETURA.md:266` | Trava por wiki (arquivo ou flag) com mensagem clara; escrita atômica (temporário + rename); watcher silenciado durante escrita. |
| P1-12 | **Cache reaproveita resultado errado ao mudar limites.** A chave não inclui `maxFileChars`, flags de truncamento, bloco de domínio nem provedor/URL; mudar `maxFileChars` reusa digest gerado com outro recorte. Cache também não tem limpeza. | `ARQUITETURA.md:136`, `ARQUITETURA.md:64-66` | Incluir tudo que altera o prompt na chave; limpar entradas órfãs por execução ou por limite. |
| P1-13 | **Compatibilidade OpenAI:** `max_tokens` é rejeitado por modelos novos (série o/GPT-5) e alguns não aceitam `temperature`; o documento especifica só `max_tokens`/`temperature`. | `ARQUITETURA.md:225` | Em HTTP 400 citando `max_tokens`, reenviar com `max_completion_tokens`; omitir `temperature` quando não suportado; registrar limitação no README. |
| P1-14 | **Sem retentativa em 429/5xx.** Uma execução de 150 lotes para no primeiro 429, mesmo com todos os lotes anteriores pagos e em cache. | `ARQUITETURA.md:228` | 2–3 tentativas com espera crescente e `Retry-After`; cancelamento do usuário não retenta. |
| P1-15 | **Âncoras `#seção` não funcionam sem regra própria.** `markdown-it` não gera `id` em títulos por padrão; a UI promete âncoras com scroll suave e o grafo aceita `[[Título#seção]]`. | `ARQUITETURA.md:152`, `ARQUITETURA.md:307`; `ESTUDO-LLM-WIKI.md:186` | Regra de heading com `id` (slug compatível com a resolução de links) e teste de âncora. |
| P1-16 | **Codificação no Windows:** arquivo Latin-1/CP1252 vira texto com caractere de substituição silencioso (ou é pulado como binário se for UTF-16 com NUL); caminhos >260 caracteres podem falhar. | `ARQUITETURA.md:110-111` | Detectar UTF-16 por BOM; marcar `encoding` quando houver muitos U+FFFD e pular com motivo; tratar caminho longo. |
| P1-17 | **Colisões e caracteres perigosos em slugs/títulos:** Windows não diferencia caixa (`README.md`/`readme.md`), nomes reservados (`con`, `nul`…), títulos com `[ ] | #` quebram wikilinks, aspas/quebras quebram o frontmatter se não escapadas pelo `yaml`. | `ARQUITETURA.md:142-146` | Unicidade sem caixa, lista de nomes reservados, sanitizar caracteres de wikilink no título, serializar frontmatter com `yaml.stringify`. |
| P1-18 | **`ask` não tem identificador de requisição.** O contrato não permite saber a qual pergunta a resposta pertence, então "ignora respostas de pergunta substituída" não é implementável de forma confiável. | `src/types.ts:548-555`; `ARQUITETURA.md:206` | Adicionar `askId` em `AskResponsePayload` e no pedido; descartar resposta com id antigo; abortar ao fechar a gaveta. |
| P1-19 | **Imagens locais não carregam** com `localResourceRoots: [media]`; páginas com `![...](imagem.png)` da pasta analisada ou de `raw/assets` ficam quebradas. O estudo só diz que imagem externa vira link. | `ESTUDO-LLM-WIKI.md:183-187`; `ARQUITETURA.md:261` | Decidir: renderizar imagem local como link (simples e seguro) ou adicionar a raiz da wiki a `localResourceRoots` por painel, servindo só extensões de imagem conhecidas e sem SVG ativo. |
| P1-20 | **Escrita de `raw/sources` pode sair da wiki via symlink/junction** na pasta de origem; a varredura não segue link, mas o caminho relativo de um arquivo real dentro de pasta linkada ainda pode ser copiado para destino resolvido. | `ARQUITETURA.md:108`, `ARQUITETURA.md:121` | Conferir que o destino resolvido de cada escrita começa dentro de `kbPath`. |
| P1-21 | **`sourceRoot`/`kbPath` absolutos gravados em `manifest.json`/`state.json`** vazam nome de usuário/caminho local se a wiki for versionada. | `src/types.ts:79-80`, `src/types.ts:107-108` | Gravar caminho relativo à wiki (ou só o nome da pasta) e reconstruir o absoluto ao abrir. |
| P1-22 | **Lint com regra em aberto no próprio documento:** "`query`?" e "O log não entra no cálculo do lint antes de ser gravado?"; a ordem cálculo → relatório → log precisa ser fechada. | `ARQUITETURA.md:213`, `ARQUITETURA.md:218` | Decidir: `query` entra como página de conteúdo (pode ser órfã); `log` nunca conta; calcular, gravar relatório, anexar log. |
| P1-23 | **`saveSettings`, `ask`, `saveAnswer` sem limites no contrato:** pergunta/resposta gigantes viram custo e arquivo enorme; números fora de faixa ou enum inválido podem ir para `settings.json`. | `src/types.ts:187-207`, `src/types.ts:593-597` | Validar no lado da extensão (enums, finitos, min/max, tamanho máximo); teste com payloads inválidos. |

### P2 — sugestões

| # | Achado | Evidência | Sugestão |
|---|---|---|---|
| P2-1 | Documento de arquitetura com perguntas internas pendentes e protocolo descrito como "a adicionar" mesmo já existindo em `types.ts` (`generateWiki`, `openSettings`, `refresh`). | `ARQUITETURA.md:305-306`, `ARQUITETURA.md:329`; `src/types.ts:598-600` | Atualizar o texto para refletir o contrato real; remover interrogações. |
| P2-2 | `ScanSkipped.reason` é `... | string`, anulando a união. | `src/types.ts:135` | Fechar a união incluindo `encoding`, `secret`, `too-long`. |
| P2-3 | `onToken` existe em `ChatRequest`, mas os provedores HTTP usam `stream: false`; a UI não mostra texto incremental. | `src/types.ts:220-227`; `ARQUITETURA.md:225-227` | Remover `onToken` ou documentar que só `vscode-lm` usa; para consulta longa, avaliar streaming. |
| P2-4 | `.vscodeignore` não exclui `package-lock.json` (≈156 KB) nem `media/screenshots/**` entra no pacote; README precisa de URLs absolutas ou incluir as imagens. | `.vscodeignore:17-19` | Excluir `package-lock.json`; decidir imagens do README (URLs `raw.githubusercontent.com` ou incluir em `media/`). |
| P2-5 | UI fixa em pt-BR, mas `outputLanguage` aceita `en`/`es`. | `package.json:222-237` | Deixar explícito no README que só o conteúdo gerado muda, ou adotar `l10n`. |
| P2-6 | `retainContextWhenHidden: true` consome memória; `vscode.setState` já é usado para ajustes do grafo. | `ARQUITETURA.md:261` | Avaliar remover `retainContextWhenHidden` e restaurar estado por `getState/setState`; testar. |
| P2-7 | Sem `galleryBanner`, sem `walkthroughs`, sem `order`/`tags` nas configurações; `publisher` (`cerebro-studio`) difere do `author` (`Gomes`). | `package.json:6-9`, `package.json:159-307` | Curadoria de Marketplace; confirmar publisher antes de publicar. |
| P2-8 | Erros de provedor não padronizam `usage` (tokens) no `RunResult`. | `src/types.ts:229-239`, `src/types.ts:430-472` | Guardar `usage` e mostrar custo/tokens no resultado quando disponível. |
| P2-9 | Estudo cita "mais de 3.700 repositórios" e "setembro de 2026" sem fonte primária no texto (só o link do levantamento); typo "levamento". | `ESTUDO-LLM-WIKI.md:13`, `ESTUDO-LLM-WIKI.md:63` | Suavizar ("segundo o levantamento referenciado") ou citar a data da consulta; corrigir typo. |
| P2-10 | `raw/sources` duplica até 150 MB (300 × 512 KB) dentro da pasta do usuário sem aviso de espaço. | `ARQUITETURA.md:121`; `package.json:254-268` | Mostrar tamanho estimado na prévia (P1-3) e explicar no README como limpar `raw/`/`.openllm/cache`. |

---

## 2. Análise crítica do produto e do Graph View

### 2.1 Graph View: Obsidian × OpenLLM Wiki (seção 10 do `ARQUITETURA.md`)

| Área | Obsidian (estudo §4) | Especificado no OpenLLM (`ARQUITETURA.md` §10.2) | Avaliação e lacuna |
|---|---|---|---|
| **Filtros** | Busca de arquivos, tags, anexos, arquivos existentes, órfãos | Busca por título/resumo/tag, switch "Mostrar órfãos", switch por tipo de página com contagem | Adaptação boa. Falta definir se "órfão" é grau 0 no grafo **filtrado** ou na wiki inteira (o lint usa a wiki inteira; a UI deve bater com o lint). Busca não destaca os nós correspondentes no canvas. |
| **Grupos** | Vários grupos com consulta livre + cor, aplicados em ordem | Lista fixa por tipo de página com cor editável (`<input type="color">`) | Aqui "Grupos" é, na prática, **cores por tipo**. Para quem conhece o Obsidian, o rótulo promete regras por busca/tag e entrega legenda colorida. Sugestão barata: permitir grupos por tag (as tags já estão no frontmatter) ou renomear para "Cores por tipo". |
| **Exibição** | Setas, *text fade threshold*, tamanho do nó, espessura do link, animar | Setas, esmaecimento dos rótulos (0–100), tamanho dos nós (0,5–2,0), espessura dos links (0,5–2,5) | Falta o controle **"Animar"** (ligar/desligar a física/transições) e a semântica do esmaecimento (ver P1-9). Setas dependem de P1-1. Tamanho do nó deve ser multiplicador sobre a escala por grau (raiz quadrada), não tamanho absoluto. |
| **Forças** | Centro, repulsão, força do link, distância do link; restaurar padrões | Centro (0–1), repulsão (0–600), força do link (0–2), distância (10–300); restaurar padrões | Faixas razoáveis, mas o mapeamento para `d3-force` precisa estar escrito: `forceCenter` quase não tem "força" (usar `forceX/forceY`), repulsão é negativa em `forceManyBody`, e `forceLink.strength` acima de 1 pode ficar rígido demais. "Restaurar padrões" no Obsidian restaura o painel inteiro; aqui não está dito. |
| **Interações** | Hover destaca nó e vizinhos e escurece o resto; clique abre; clique direito menu de contexto; roda/`+`/`-` zoom; arrastar fundo move; setas movem; `Shift` acelera | Zoom in/out/fit, engrenagem, legenda, dica, tooltip, clique abre, arrastar nó/fundo, roda | **Faltam na §10.2:** destaque de vizinhança no hover (está só no estudo §4.3), teclado (setas + `Shift`), menu de contexto, duplo clique, e o **Grafo Local** por profundidade (1–3), que é o que salva wikis grandes. Sem isso o grafo vira "bonito, mas difícil de usar" acima de ~80 páginas. |
| **Fallback** | Não se aplica (app desktop) | Lista textual se o canvas falhar; mensagem estática sem JS | "Sem JS" é quase impossível no webview do VS Code com scripts habilitados; o caso real é `getContext('2d')` nulo, CSP bloqueando script ou erro de runtime. Precisa de `<noscript>` estático no HTML + `try/catch` no boot + lista acessível **sempre disponível** por botão, não só na falha. |
| **Acessibilidade** | App desktop (não é referência aqui) | Foco visível, ARIA, reduced motion, contraste AA | Canvas não é navegável por teclado; o tooltip só no hover não serve a leitor de tela. Ver A11Y-01 a A11Y-11 no checklist; três cores da paleta falham AA como texto. |
| **Performance** | Otimizado em Electron | Canvas + `d3-force`, rótulos com halo | Especificação não fala em pausar simulação fora de foco, limitar nós, nem desenhar rótulos só acima de certo zoom; com 1.000+ nós e rótulos em todo quadro o arrasto engasga. |

### 2.2 Fluxo progresso → resultado final → abertura do grafo

O fluxo especificado (`ARQUITETURA.md:321-326`):

```
[execução termina "done"]
        │
        ▼
webview muda sozinho para aba Grafo ──► overlay central "Wiki pronta"
        │                                   ├─ [Explorar o grafo]  → fecha overlay
        │                                   └─ [Ver relatório]     → fecha e vai p/ Resultado
        ▼
grafo aparece atrás do cartão
```

O que pode frustrar:

1. **Roubo de contexto.** Quem está lendo a aba Wiki ou o Resultado durante uma reanálise é jogado para outra aba e recebe um cartão por cima do conteúdo. No Obsidian nada troca de aba sozinho. Recomendação: só trocar de aba automaticamente quando a execução começou da tela vazia e o usuário não clicou em nada durante a execução; nos demais casos, badge na aba Grafo + toast com ação "Explorar grafo".
2. **O prêmio escondido atrás do cartão.** O primeiro contato com o grafo é um overlay cobrindo o grafo. Em 320 px o cartão ocupa quase toda a largura: o usuário clica em "Explorar" sem nunca ter visto o grafo. Melhor: cartão lateral/inferior não modal no desktop, ou o resultado vive na aba Resultado e o grafo fica a um clique.
3. **Duplicação.** O overlay repete contagens e 3–4 descobertas que já existem na aba Resultado. Duas telas de conclusão com a mesma informação = manutenção dobrada e dúvida sobre qual é a "oficial".
4. **Repetição em reload.** `retainContextWhenHidden: true` segura o estado, mas se o webview recarregar (extensão reiniciada, painel restaurado) e receber `run` já em `done`, o overlay pode reaparecer. Controlar por `run.id` (mostrar uma vez por execução).
5. **Foco.** "Foco vai para o cartão" precisa ser `role="dialog"` + `aria-modal="true"` só se for modal de verdade, com foco no botão primário, `Esc` fecha e o foco volta ao botão que iniciou ou ao canvas. Se não for modal, não capturar foco.
6. **Estados de erro/cancelado** não podem trocar de aba nem mostrar overlay; o cartão de erro fica no Resultado com "Tentar novamente" e "Configurar modelo".

### 2.3 Produto: o que mais pode frustrar

- **Custo invisível.** O usuário clica em "Gerar Wiki" e só descobre o tamanho da conta depois. A prévia com arquivos, lotes e estimativa (P1-3) é o ponto de confiança mais importante do produto.
- **Confiança no conteúdo.** A wiki é gerada por IA; o estudo cita "páginas confiantemente erradas". As fontes por página ajudam, mas o README e o cabeçalho das páginas devem dizer que é rascunho assistido por IA, não verdade.
- **Privacidade.** O usuário precisa saber, antes de rodar, que o conteúdo dos arquivos (truncado) vai para o provedor escolhido e que `raw/sources` é uma cópia local. Sem isso, gerar a wiki num repositório com `.env` é um acidente esperando para acontecer (P0-1).
- **Idioma.** UI em pt-BR fixa e conteúdo em `en`/`es` é uma combinação estranha; decidir e documentar.
- **Multi-root e pasta errada.** Gerar dentro da raiz do workspace cria `openllm-wiki/` versionável no meio do projeto; o README deve orientar o `.gitignore` (ou a extensão pergunta uma vez).
- **`purpose.md`/`schema.md` prometem ser editáveis**, mas não ficou claro se o conteúdo editado é enviado ao modelo em execuções seguintes; se não for, o usuário edita e não vê efeito.

---

## 3. Inconsistências entre documentos e contratos

| Onde | O que diz | Conflito / observação |
|---|---|---|
| `ARQUITETURA.md:305-306`, `:329` | "adicionar mensagem `generateWiki`", "adicionar `openSettings` ao protocolo" | `src/types.ts:598-600` já contém `generateWiki`, `openSettings`, `refresh`. Atualizar o texto. |
| `ARQUITETURA.md:213`, `:218` | "`query`?" e pergunta sobre ordem do lint | Regra não fechada; ver P1-22. |
| `ARQUITETURA.md:154` × `src/types.ts:57-65` | Arestas com direção para "Setas" | Contrato sem contagem direcional; ver P1-1. |
| `ARQUITETURA.md:314` × `ESTUDO-LLM-WIKI.md:129` | "Grupos" e "Exibição" | Estudo promete "Animate" e *text fade threshold*; §10.2 omite "Animar" e não define o esmaecimento. |
| `ARQUITETURA.md:320` | Fallback "sem JS" e "se o canvas falhar" | Mecanismo de detecção não especificado; ver A11Y-06/UX-19. |
| `ARQUITETURA.md:178` × `package.json:238-305` | Escopo de máquina para provedor/URL | Só provedor/modelo/URL são `machine`; custo e `wikiFolderName` são `window`; ver P1-4. |
| `ESTUDO-LLM-WIKI.md:186-187` | Imagens externas viram link; nada sobre locais | Imagem local não carrega com `localResourceRoots: [media]`; ver P1-19. |
| `ARQUITETURA.md:368` × `LICENSE`/`package.json:7-9` | Commits com autoria do dono, sem trailer | `author: Gomes`, `publisher: cerebro-studio`; confirmar identidade e publisher. |
| `ARQUITETURA.md:344` × `.vscodeignore:17-19` | `media/` guarda screenshots e banner | Excluídos do `.vsix`; README precisa de URLs absolutas ou incluí-los. |
| `ARQUITETURA.md:361-368` × `package.json:314` | CI verde e testes | `npm test` é placeholder que falha; sem `.github/`. |
| `ESTUDO-LLM-WIKI.md:137` × `ARQUITETURA.md:318` | `forceCenter` como "center force" | `forceCenter` não tem força proporcional como o slider sugere; usar `forceX/forceY`. |

---

## 4. Decisões que precisam do Sênior

1. **Segredos na varredura (P0-1):** aprovar a lista padrão de exclusão de arquivos de segredo (`.env*`, chaves, credenciais, `.aws`, `.ssh`, `.npmrc`, `.netrc` etc.) e o motivo `secret` em `skipped`? Algum caso legítimo que o dono queira permitir via `openllm.excludeGlobs` invertido?
2. **Páginas editadas à mão (P0-2):** adotar marcador `generated: true` no frontmatter e nunca apagar/sobrescrever página sem o marcador (ou com `updated` diferente do último run)? Backup `.bak` ou só aviso?
3. **Síntese e limite de saída (P0-3):** subir o padrão de `maxOutputTokens` para 8.192 (ou dinâmico na síntese) e aceitar visão geral de fallback determinística em vez de falhar a execução?
4. **`index.md`/`log.md` no grafo (P1-2):** excluir do grau e de `topHubs` e ocultar por padrão, ou manter como nós normais? Recomendo excluir do grau e ocultar por padrão.
5. **Contrato `GraphEdge` (P1-1):** aprovar acrescentar `forward`/`backward` (mudança aditiva em `types.ts`) para as setas funcionarem?
6. **Escopo das configurações (P1-4):** mover `maxFiles`, `maxFileBytes`, `maxFileChars`, `maxTotalChars`, `batchChars`, `maxOutputTokens`, `temperature`, `excludeGlobs` e `wikiFolderName` para `machine`? Isso impede `.vscode/settings.json` de controlar custo e pasta, ao preço de não poder ajustar por workspace.
7. **Prévia de custo (P1-3 / UX-01):** confirmar que a primeira execução e o "Reanalisar" com mudanças mostram estimativa e pedem confirmação; definir `force` = ignorar cache.
8. **Imagens locais (P1-19):** renderizar como link (mais simples e seguro) ou ampliar `localResourceRoots` para a raiz da wiki por painel?
9. **Escopo do grafo na v0.1.0:** entra **Grafo Local (profundidade 1–3)** + **teclado (setas/`Shift`)** + **lista acessível sempre disponível** + **menu de contexto**, ou parte fica para 0.2? Sem grafo local e teclado, o grafo fica abaixo do padrão Obsidian estudado.
10. **Fluxo de conclusão (UX-02/03):** manter troca automática de aba + overlay só quando a execução começou da tela vazia e o usuário não interagiu, com badge/toast nos demais casos? Recomendo sim.
11. **Fallback sem JS (UX-19):** aceitar `<noscript>` estático + `try/catch` no boot + lista acessível por botão como a interpretação prática do requisito?
12. **README e imagens:** usar URLs absolutas do GitHub para screenshots/banner (funciona no Marketplace e no GitHub) ou incluí-los no `.vsix`?
13. **Publisher/identidade:** `cerebro-studio` existe no Marketplace? Se a v0.1.0 sai só como `.vsix` no GitHub, confirmar que o `publisher` no manifesto não precisa existir ainda (não precisa para instalar `.vsix`; precisa para publicar).

---

## 5. Verificado, não verificado e arquivos criados

**Verificado nesta fase**

- `npx.cmd tsc --noEmit` → código 0, cobrindo `src/types.ts` e `src/webview-src/main.ts` (Node v26.15.0).
- `@types/vscode` 1.95.0 contém `lm.selectChatModels` (`index.d.ts:19700`), `LanguageModelChatMessage.User` (`:19391-19399`), `LanguageModelChatResponse.text: AsyncIterable<string>` e `LanguageModelError` (`:19600`), coerente com o estudo e com `engines.vscode ^1.95.0`.
- `@vscode/vsce` rejeita ícone ausente (`node_modules/@vscode/vsce/out/package.js:830-831`).
- Contraste WCAG calculado para 39 pares cor/fundo da paleta: 8 abaixo de 4,5:1 (tabela em P1-10).
- Arquivos ausentes listados na seção 0.

**Não verificado (Fase 2, quando o Sênior avisar)**

- Código de `src/**` (extensão, pipeline, provedores, webview), `test/**`, `integration/**`, `scripts/**`, `README.md`, `.vsix` gerado, CI, instalação em perfil limpo, execução real do grafo em 320–1440 px, leitor de tela, API real de qualquer provedor (sem gastar tokens).
- Requisitos de Marketplace além do que está no manifesto (publisher real, PAT) não foram testados; nada foi publicado, instalado, commitado ou enviado.

**Arquivos criados por mim**

- `docs/REVISAO-CHECKLIST.md`
- `docs/REVISAO-FASE1.md`
