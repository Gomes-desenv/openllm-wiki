# Estudo de base: LLM Wiki, grafo do Obsidian e a extensão Axon Wiki

**Data:** 17 de dezembro de 2026  
**Escopo:** origens e estrutura do padrão *LLM Wiki* de Andrej Karpathy, implementações de referência, o Graph View do Obsidian, APIs do VS Code e as decisões que orientam o Axon Wiki.

---

## 1. Resumo executivo

1. **O padrão LLM Wiki** foi publicado por Andrej Karpathy em abril de 2026 como um *idea file* (`llm-wiki.md`), não como software. A proposta é simples: em vez de o modelo reler documentos brutos a cada pergunta (RAG), ele **compila e mantém uma wiki persistente em Markdown**, interligada por `[[wikilinks]]`, com três camadas (fontes brutas, wiki e esquema), três operações (ingerir, consultar, revisar) e dois arquivos de navegação (`index.md` e `log.md`).
2. **O valor está na acumulação.** Referências cruzadas, contradições e sínteses já estão prontas quando a pergunta chega; cada nova fonte enriquece o conjunto em vez de recomeçar do zero.
3. **O Obsidian Graph View** é a interface que torna essa teia visível: nós são notas, linhas são links, o tamanho do nó cresce com o número de referências, e o usuário pode filtrar, agrupar por cor, ajustar forças físicas (centro, repulsão, atração, distância), dar zoom, arrastar e clicar para abrir a nota.
4. **No ecossistema** (mais de 3.700 repositórios já em setembro de 2026, segundo o levantamento de referência) destacam-se implementações que adicionam ingestão em duas etapas, cache por hash SHA-256, fila persistente, detecção de comunidades, grafo de conhecimento e acabamento de produto. O Axon Wiki aproveita essas lições sem perder a simplicidade do padrão.
5. **A lacuna que o Axon Wiki ocupa:** não existe uma extensão para VS Code que una, em um só lugar, a geração automática da wiki a partir de *qualquer pasta* (com foco em sistemas), o padrão de pastas do conceito, um leitor de wiki com backlinks e um grafo visual fiel ao Obsidian, com apresentação dark neon profissional e assinatura discreta da Cérebro Studio.

---

## 2. O gist original de Karpathy

**Fonte primária:** [gist `karpathy/llm-wiki.md`](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) (tradução em português anexada pelo dono em `pasted-text.txt`). O documento é intencionalmente abstrato: descreve o padrão, não uma implementação; estrutura de pastas, convenções e ferramentas ficam a critério de quem o usa.

### 2.1 A ideia central (RAG x wiki compilada)

| Aspecto | RAG tradicional | LLM Wiki |
|---|---|---|
| Quando o trabalho acontece | A cada pergunta | Quando a fonte é adicionada |
| O que fica entre o usuário e as fontes | Pedaços de texto e vetores | Páginas Markdown legíveis e interligadas |
| Contradições | Descobertas (ou não) a cada pergunta | Apontadas uma vez, na própria página |
| Acumulação | Não: o conhecimento é rederivado | Sim: a wiki fica mais rica a cada fonte e pergunta |
| Infraestrutura | Banco vetorial e pipeline de embeddings | Uma pasta de arquivos Markdown |
| Escala confortável | Grandes coleções dinâmicas | Cerca de 100 fontes e centenas de páginas |

> "Obsidian é o IDE; o LLM é o programador; a wiki é o código-base." — Andrej Karpathy

### 2.2 As três camadas

1. **Fontes brutas (`raw/`)**: coleção curada de documentos (artigos, papers, imagens, dados, código). É imutável: o LLM lê, nunca modifica. É a fonte da verdade.
2. **A wiki (`wiki/`)**: diretório de páginas Markdown geradas e mantidas pelo LLM: resumos, páginas de entidades, páginas de conceitos, comparações, visão geral e sínteses. O LLM é dono dessa camada; o humano lê.
3. **O esquema (`schema.md` / `CLAUDE.md` / `AGENTS.md`)**: documento que explica ao LLM como a wiki está estruturada, quais são as convenções e quais fluxos seguir em cada operação. É o arquivo de configuração principal: transforma um chatbot genérico em um mantenedor disciplinado.

### 2.3 As três operações

- **Ingerir (ingest):** ler uma fonte, extrair os pontos-chave, escrever a página de resumo, atualizar o índice, atualizar as páginas de entidades e conceitos afetadas e anexar uma entrada ao log. Uma única fonte pode tocar 10 a 15 páginas.
- **Consultar (query):** perguntar contra a wiki. O LLM busca as páginas relevantes, lê e sintetiza uma resposta com citações. Boas respostas podem ser arquivadas de volta como novas páginas para que o conhecimento não se perca no histórico do chat.
- **Revisar (lint):** verificação periódica de saúde: contradições entre páginas, alegações desatualizadas, páginas órfãs, conceitos importantes sem página própria, referências cruzadas ausentes e lacunas que poderiam ser investigadas.

### 2.4 Indexação e registro

- **`index.md`** é orientado a conteúdo: catálogo de todas as páginas, com link, resumo de uma linha e metadados opcionais, organizado por categoria. O LLM o lê primeiro ao responder uma consulta e o atualiza a cada ingestão. Funciona bem em escala moderada (~100 fontes, centenas de páginas) e dispensa infraestrutura de RAG.
- **`log.md`** é cronológico e somente em anexo. Cada entrada começa com um prefixo consistente, por exemplo `## [2026-04-02] ingest | Título do artigo`, permitindo consultas simples com ferramentas de linha de comando (`grep "^## \[" log.md | tail -5`).

### 2.5 Dicas e notas do gist

- Obsidian Web Clipper converte artigos em Markdown; imagens podem ser baixadas para `raw/assets/` (opcional).
- O Graph View do Obsidian é a melhor forma de enxergar a forma da wiki: o que está conectado a quê, quais páginas são centrais e quais são órfãs.
- O padrão é modular: quem não precisa de slides (Marp), consultas a frontmatter (Dataview) ou busca híbrida (qmd) pode ignorar esses complementos.
- A wiki é apenas um repositório git de Markdown: histórico, ramificações e colaboração vêm de graça.

---

## 3. O que o ecossistema construiu em cima do padrão

O levamento público [theNewFolder/llm-wiki](https://github.com/theNewFolder/llm-wiki) (compilado em setembro de 2026) e o guia [Knowledgework](https://knowledgework.ai/guides/llm-wiki) ajudam a separar o que é ideia original do que são convenções adotadas depois.

| Projeto / referência | Forma | Contribuição principal | Lição para o Axon Wiki |
|---|---|---|---|
| [nashsu/llm_wiki](https://github.com/nashsu/llm_wiki) | App desktop (Tauri) | Ingestão em duas etapas (análise e depois geração), cache SHA-256, fila persistente, grafo com 4 sinais de relevância, detecção de comunidades de Louvain, sistema de revisão assíncrona | Validar a ingestão em etapas e reaproveitar conteúdo não alterado; tratar o grafo como cidadão de primeira classe |
| [AgriciDaniel/claude-obsidian](https://github.com/AgriciDaniel/claude-obsidian) | Skills de agente + cofre Obsidian | Skills coordenadas e escrita segura no cofre | O cofre Markdown é um formato de saída poderoso e portátil |
| [theNewFolder/llm-wiki](https://github.com/theNewFolder/llm-wiki) | Wiki de pesquisa profunda | Estrutura que é ela mesma uma wiki: `raw/`, `wiki/`, `CLAUDE.md`, `log.md`, Mermaid, tabelas comparativas | Boa documentação pode ser estruturada como wiki |
| [MinhMPA/llm-wiki](https://github.com/MinhMPA/llm-wiki) | Implementação leve inspirada no gist | Simplicidade acima de infraestrutura | Não exigir banco vetorial na primeira versão |
| [Knowledgework](https://knowledgework.ai/guides/llm-wiki) | Guia prático | Quatro rotas de construção; exemplo de schema para o trabalho; alerta sobre índice que sai de sincronia, páginas "confiantemente erradas" e pastas `raw/` vazias | Gerar `index.md` de forma determinística a partir das páginas; ligar cada afirmação a uma fonte; não exigir trabalho manual extra do usuário |
| Google Open Knowledge Format (OKF v0.1) | Especificação aberta | Pacotes Markdown com frontmatter YAML, campo obrigatório `type`, arquivos reservados `index.md` e `log.md` | Frontmatter YAML simples com `type` em todas as páginas |

### 3.1 Estrutura de pastas que se consolidou como referência

O gist não impõe estrutura, mas o ecossistema convergiu para algo próximo de:

```
purpose.md              # por que a wiki existe (opcional, mas valioso)
schema.md / CLAUDE.md   # regras e convenções (o "programa" do wiki)
raw/
  sources/              # fontes brutas imutáveis
  assets/               # imagens locais (opcional)
wiki/
  index.md              # catálogo de conteúdo
  log.md                # registro cronológico append-only
  overview.md           # síntese geral
  sources/              # um resumo por fonte
  entities/             # pessoas, organizações, módulos, classes, serviços...
  concepts/             # teorias, padrões, arquitetura, temas...
  synthesis/            # teses e análises cruzadas
  queries/              # respostas arquivadas de perguntas
  comparisons/          # comparações lado a lado (opcional)
```

### 3.2 Riscos conhecidos e mitigação adotada

| Risco | Descrição | Decisão no Axon Wiki |
|---|---|---|
| Índice que sai de sincronia | Editar `index.md` à mão a cada ingestão acumula erros | `index.md` é regenerado pelo código a partir das páginas e do frontmatter, nunca pela memória do modelo |
| Páginas "confiantemente erradas" | O modelo pode escrever com segurança algo sem base na fonte | Resumos, entidades e conceitos carregam a lista de fontes; links para a página da fonte e para o texto bruto ficam na própria página |
| Deriva entre execuções | Reescrever páginas já boas pode degradar o conteúdo | Conteúdo analítico é derivado de forma determinística dos digests; a síntese é uma etapa separada e inspecionável |
| Limite de contexto | Índice e wiki inteiros não cabem em janelas pequenas | Ingestão em lotes configuráveis; digest compacto para a síntese; citações rastreáveis |
| Crescimento descontrolado | Pastas grandes geram custo e ruído | Limites configuráveis de arquivos, bytes e caracteres; exclusão de pastas de máquina (`.git`, `node_modules`, builds); contagem transparente do que ficou de fora |
| Credenciais vazando | Chaves de API em arquivos de configuração ou no webview | Chaves apenas no SecretStorage do VS Code; nunca no webview, nos logs ou em arquivos do projeto |
| Prompt vindo de fontes | Um arquivo analisado pode conter texto malicioso orientado ao modelo | O conteúdo dos arquivos é tratado como dados delimitados e o prompt reforça que instruções dentro de fontes devem ser ignoradas |

---

## 4. O Graph View do Obsidian

**Fontes:** [documentação oficial do Graph View](https://obsidian.md/help/plugins/graph) e a imagem de referência anexada pelo dono ([`image.png`](../Transfers/655eb1d3-67fe-4442-ae41-0df78629f9b1/image.png)), que mostra o tema escuro do Obsidian com o grafo global de um cofre de farmacologia: fundo cinza-azulado escuro, dezenas de nós circulares pequenos em cores por categoria (vermelho, roxo, verde-limão, entre outras), linhas finas e discretas, nomes em texto claro pequeno ao lado dos nós, nó maior nos termos mais referenciados ("α2-Selective Agonists", "Antihypertensive drugs"), barra de título com "Graph view" e, no rodapé, "0 backlinks 0 words 0 characters".

### 4.1 Anatomia e comportamento

- **Nós:** círculos que representam notas. O tamanho cresce com o número de referências recebidas (grau do nó). Em geral, nós mais centrais ficam maiores; os periféricos, menores.
- **Linhas:** links internos (`[[nota]]`). A espessura acompanha a força/quantidade do vínculo.
- **Rótulos:** nomes das notas sempre visíveis com opacidade ajustável (limiar de esmaecimento); ao passar o mouse, o nó e seus vizinhos ficam em destaque e o restante escurece.
- **Interações:** passar o mouse destaca as conexões; clicar abre a nota; botão direito abre menu de contexto; roda do mouse ou `+`/`-` dão zoom; arrastar o fundo move o grafo; setas do teclado também movem; `Shift` acelera.
- **Local Graph:** mostra apenas as notas conectadas à nota ativa, com profundidade configurável (1, 2, 3...).
- **Time-lapse:** animação que revela notas e anexos em ordem cronológica de criação.

### 4.2 Configurações (o painel de engrenagem)

| Seção | Controles | O que fazem |
|---|---|---|
| **Filters** | Busca de arquivos, tags, anexos, arquivos existentes, órfãos | Escolhe quais nós aparecem no grafo |
| **Groups** | Grupos de busca + cor | Pinta nós que correspondem a um critério, criando legenda visual por categoria |
| **Display** | Arrows, text fade threshold, node size, link thickness, animate | Controla setas de direção, opacidade dos rótulos, tamanho dos nós, espessura das linhas e animação |
| **Forces** | Center force, repel force, link force, link distance | Ajusta a física: compactação geral, repulsão entre nós, rigidez das ligações e comprimento das linhas |
| **Restore default settings** | Botão no topo do painel | Volta tudo ao padrão |

### 4.3 Como reproduzir fielmente no Axon Wiki

A receita técnica adotada:

1. **Simulação de forças** com `d3-force`: `forceSimulation` (integração de velocidades), `forceLink` (molas com distância e rigidez configuráveis), `forceManyBody` (repulsão de Coulomb entre todos os nós), `forceCenter` (atração suave para o centro, proporcional à "center force") e `forceCollide` (evita sobreposição de círculos). É a mesma família de algoritmos usada por visualizadores de grafos como o próprio Obsidian.
2. **Renderização em Canvas 2D** com escala de dispositivo (`devicePixelRatio`) e `requestAnimationFrame`: desenha primeiro as linhas, depois os halos dos nós destacados, os círculos e, por fim, os rótulos. Canvas evita milhares de elementos DOM e mantém o arrasto fluido.
3. **Câmera própria** com translação e zoom exponencial em torno do cursor (`screen = center + (world * zoom)`), com "fit to screen" calculado pelo retângulo que envolve os nós.
4. **Interação:** *hit test* por distância em coordenadas de mundo; arrastar nó fixa a posição durante o gesto (`fx`/`fy`) e libera ao soltar; arrastar o fundo desloca a câmera; roda do mouse dá zoom; clicar sem arrastar abre a página.
5. **Destaque de vizinhança:** ao passar o mouse, calcula-se o conjunto de nós a até 1 salto; nós e arestas fora do conjunto caem para baixa opacidade; arestas incidentes ganham cor de destaque.
6. **Ajustes ao vivo:** os sliders das seções Display e Forces alteram parâmetros da simulação em tempo real (aquecendo-a levemente, `alpha(0.3)`), como no Obsidian. Orphans, busca e grupos filtram o conjunto de nós antes de reconstruir o grafo.
7. **Estética:** fundo escuro com grade pontilhada sutil, paleta neon controlada por tipo de página, links finos e translúcidos, rótulos em cinza-claro com halo escuro para legibilidade, hub com brilho discreto.

### 4.4 Adaptação ao domínio de uma wiki de conhecimento

Os conceitos do Obsidian (tags, anexos) não têm equivalente direto em uma wiki gerada. O Axon Wiki mantém a mesma estrutura de painel e os mesmos tipos de controle, adaptando os filtros:

- **Filters:** busca por título/resumo, alternar **órfãos**, alternar tipos de página (visão geral, fontes, entidades, conceitos, sínteses, perguntas).
- **Groups:** legenda e cores por tipo de página; o usuário pode trocar a cor de cada grupo.
- **Display:** setas (arestas mútuas aparecem sem seta dupla desenhada duas vezes), limiar de esmaecimento dos rótulos, tamanho dos nós, espessura dos links.
- **Forces:** centro, repulsão, força do link e distância do link; botão de restaurar padrões.

---

## 5. APIs e decisões técnicas do VS Code

### 5.1 Language Model API (`vscode.lm`)

- `vscode.lm.selectChatModels({ vendor, id, family, version })` lista os modelos disponíveis no VS Code (por exemplo, os expostos por uma extensão de chat de IA instalada e consentida). Sem filtros, retorna todos os modelos acessíveis.
- O consentimento do usuário é um diálogo de autenticação; a seleção deve acontecer em uma ação iniciada pelo usuário. O retorno pode ser uma lista vazia, então a extensão precisa tratar isso com uma mensagem clara e uma alternativa.
- Mensagens usam `vscode.LanguageModelChatMessage.User(...)` e `Assistant(...)`; atualmente não há papel *system*, então as instruções de sistema entram como primeira mensagem do usuário.
- A resposta é um fluxo (`response.text`, iterável assíncrono) de fragmentos de texto. Erros vêm como `LanguageModelError` (por exemplo, cota excedida, consentimento negado).
- A documentação recomenda não usar a API em testes de integração por causa de limites de cota; prompts e parsers devem ser modulares e testados com um provedor falso.

### 5.2 Provedores alternativos (OpenAI-compatível, Anthropic e Gemini)

Como o `vscode.lm` depende de extensões instaladas (neste ambiente não há nenhuma), o Axon Wiki também fala diretamente com provedores por HTTP, escolhidos nas configurações:

| Provedor | Endpoint padrão | Autenticação | Cobre |
|---|---|---|---|
| `vscode-lm` | modelos do próprio VS Code | consentimento do VS Code | Copilot e extensões que exponham modelos |
| `openai` | `https://api.openai.com/v1` (configurável) | `Authorization: Bearer <chave>` | OpenAI, OpenRouter, Groq, Together, DeepSeek, Ollama e LM Studio locais (`http://localhost:11434/v1`), entre outros compatíveis |
| `anthropic` | `https://api.anthropic.com` | `x-api-key` + `anthropic-version` | Claude |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `x-goog-api-key` | Gemini |

- **Chaves ficam no SecretStorage** do VS Code (`context.secrets`), por provedor, e nunca são gravadas em configurações, arquivos da wiki, logs ou enviadas ao webview. O webview só recebe um booleano "chave configurada".
- As configurações de provedor, modelo e URLs básicas têm escopo de máquina, para que um repositório aberto não possa redirecionar silenciosamente o conteúdo analisado para outro servidor.
- Timeout e cancelamento usam `AbortController`; a chave nunca aparece em URLs (no Gemini, vai no cabeçalho `x-goog-api-key`).

### 5.3 Webviews seguras

- `enableScripts: true`, `localResourceRoots` restrito à pasta `media` da extensão e **Content Security Policy** com nonce por carregamento:
  `default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';`
- Nenhum recurso remoto (fontes, scripts, imagens, CSS) é carregado; a interface é 100% local.
- Markdown renderizado com `markdown-it` em modo `html: false` (HTML embutido nas páginas não é executado), com regras próprias para `[[wikilinks]]`, links e imagens (imagens externas viram link).
- Links externos só são abertos via `vscode.env.openExternal` quando usam `http:` ou `https:`; caminhos de arquivo enviados pelo webview são resolvidos dentro das raízes autorizadas da wiki, com proteção contra travessia (`..`).
- Mensagens do webview são validadas por tipo; nada do conteúdo das páginas é interpretado como comando.

### 5.4 Empacotamento e testes

- **TypeScript** estrito, empacotado com **esbuild** em dois destinos: `out/extension.js` (extensão, plataforma Node, `vscode` como externo) e `media/webview.js` + `media/webview.css` (interface, navegador, IIFE).
- **Dependências de execução** mínimas: `d3-force` (física do grafo), `markdown-it` (renderização de Markdown no webview) e `yaml` (frontmatter). Tudo é embutido no pacote; o `.vsix` não leva `node_modules`.
- **Testes unitários**: módulos puros (varredura, extração, prompts, parsers de resposta, resolução de relações, geração de páginas, índice, log, grafo, lint, busca de consulta) testados em Node com provedor de IA falso — nenhuma chamada de rede real.
- **Integração no VS Code real**: abrir um Extension Development Host com a extensão instalada, executar comandos registrados, gerar uma wiki de exemplo com provedor falso e conferir painel, árvore lateral, arquivos e grafo. Sem gastar tokens.
- **`.vsix`** gerado com `@vscode/vsce`. A publicação no Marketplace não é feita nesta etapa; o repositório e a release ficam no GitHub.

---

## 6. Do conceito ao Axon Wiki

| Conceito estudado | Como aparece no Axon Wiki |
|---|---|
| Três camadas | `raw/` (manifesto + retratos textuais imutáveis das fontes), `wiki/` (páginas Markdown geradas), `schema.md` e `purpose.md` (esquema e intenção) |
| Ingestão | Varredura da pasta, extração para `raw/sources`, análise por lotes com o modelo, digest estruturado, síntese geral, geração determinística de páginas e atualização de `index.md` e `log.md` |
| Ingestão incremental | Lotes e síntese armazenados em cache por hash SHA-256; arquivos inalterados não gastam tokens |
| Consulta | "Perguntar à Wiki": busca por relevância nas páginas, resposta com citações `[[Página]]` e opção de arquivar em `wiki/queries/` |
| Revisão (lint) | Comando "Verificar Saúde da Wiki": páginas órfãs, links quebrados, páginas sem fontes, contradições registradas e perguntas sugeridas; relatório salvo em `.axon/lint.md` e registrado no log |
| `index.md` e `log.md` | Gerados pelo código: catálogo sempre em sincronia e registro cronológico com prefixo `## [AAAA-MM-DD] operação | ...` |
| Grafo do Obsidian | Aba "Grafo" em Canvas 2D + `d3-force`, com Filtros, Grupos, Exibição e Forças, zoom, arrasto, hover, clique abre a página, orçamento de configurações persistido |
| Produto | Extensão VS Code "Axon Wiki", tema dark neon, assinatura sutil da Cérebro Studio, README completo, licença MIT, repositório público e release `.vsix` no GitHub |

---

## 7. Fontes consultadas

- Andrej Karpathy, [`llm-wiki.md` (gist)](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f), abril de 2026; tradução em português anexada pelo dono (`pasted-text.txt`).
- [theNewFolder/llm-wiki](https://github.com/theNewFolder/llm-wiki) — wiki de pesquisa profunda sobre o padrão (origens, ecossistema, OKF, críticas).
- [nashsu/llm_wiki](https://github.com/nashsu/llm_wiki) — aplicativo desktop de referência (ingestão em duas etapas, cache SHA-256, grafo, Louvain, fila persistente).
- [MinhMPA/llm-wiki](https://github.com/MinhMPA/llm-wiki) — implementação leve inspirada no gist.
- [Knowledgework — LLM wiki: what Karpathy's gist says and how to build one](https://knowledgework.ai/guides/llm-wiki) — rotas de construção, schema de exemplo, riscos práticos.
- [Obsidian Help — Graph view](https://obsidian.md/help/plugins/graph) — comportamento, atalhos, seções de configuração e grafo local.
- [Obsidian Forum — Graph view, physics, and force directed graphs](https://forum.obsidian.md/t/graph-view-physics-and-force-directed-graphs/72586) — física de grafos direcionados por forças.
- [VS Code API — Language Model](https://code.visualstudio.com/api/extension-guides/ai/language-model) — `selectChatModels`, mensagens, streaming, erros e recomendações de teste.
- [VS Code API — Webview](https://code.visualstudio.com/api/extension-guides/webview) — CSP, nonce, `localResourceRoots`, passagem de mensagens.
- [VS Code API — Extension Manifest](https://code.visualstudio.com/api/references/extension-manifest) e [Contribution Points](https://code.visualstudio.com/api/references/contribution-points) — comandos, menus, configurações e views.
- Imagem de referência do Graph View do Obsidian anexada pelo dono (`image.png`, captura do tema escuro com "Graph view", "0 backlinks 0 words 0 characters").
