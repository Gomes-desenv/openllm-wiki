# Política de segurança — OpenLLM Wiki

O OpenLLM Wiki é uma extensão local para VS Code que lê arquivos de uma pasta escolhida, gera uma wiki em Markdown com um provedor de IA configurado por você e exibe um grafo de conexões. Esta política resume como a segurança foi pensada e como relatar problemas.

## Versões suportadas

| Versão | Suporte a correções de segurança |
| --- | --- |
| 0.3.1 | Sim (versão atual) |
| 0.1.x–0.2.x | Não |

## Como relatar uma vulnerabilidade

- Prefira o canal privado de **Security Advisories** do repositório no GitHub: aba **Security** → **Report a vulnerability**.
- Não publique chaves, dados pessoais ou detalhes exploráveis em issues públicas antes da correção.
- Inclua versão da extensão e do VS Code, sistema operacional, passos para reproduzir, impacto e, se possível, uma prova de conceito mínima sem dados reais.
- Você receberá uma confirmação de recebimento; correções e créditos (se desejado) são combinados no próprio aviso.

## Desenho de segurança

- **Sem servidor próprio e sem telemetria.** O OpenLLM Wiki não envia dados para a Cérebro Studio nem para terceiros além do provedor de IA que você configurar.
- **Chaves de API no SecretStorage.** As chaves de OpenAI-compatível, Anthropic e Gemini ficam no cofre do VS Code (`context.secrets`) e nunca são gravadas em `settings.json`, arquivos da wiki, logs, estado do webview ou mensagens de erro. O webview recebe apenas um booleano indicando se há chave salva.
- **Configurações sensíveis com escopo de máquina.** Provedor, modelo e URLs base não podem ser alterados por um `.vscode/settings.json` de repositório; um workspace aberto não consegue redirecionar silenciosamente o conteúdo para outro servidor.
- **Webview isolado.** Content Security Policy com `default-src 'none'`, scripts apenas com nonce e `localResourceRoots` restrito à pasta `media` da extensão. Nenhum recurso remoto é carregado. `'unsafe-inline'` é permitido apenas em `style-src` para os estilos dinâmicos (cores dos nós, barras de progresso e afins); o Markdown do leitor é renderizado com `html: false` e o conteúdo das páginas não pode injetar HTML, script ou CSS.
- **Markdown sanitizado.** HTML embutido é exibido como texto; links externos só abrem com `http:`/`https:` via `vscode.env.openExternal`; imagens não são carregadas pelo leitor; `[[wikilinks]]` só navegam para páginas existentes da wiki.
- **Caminhos validados.** Arquivos abertos pelo painel são resolvidos dentro da pasta da wiki, sem travessia (`..`), caminhos absolutos ou links simbólicos para fora. A extensão nunca executa código da pasta analisada.
- **Operações na wiki gerenciada.** Leituras, gravações atômicas, cópias, renomes e remoções usam um addon nativo Node-API com operações relativas a handles de diretório; links simbólicos/reparse points não são seguidos. O empacotamento precisa ser feito para o sistema e arquitetura de destino; `npm run package` gera um VSIX para a plataforma atual.
- **Segredos da pasta são ignorados por padrão.** `.env`, `.env.*` (exceto modelos `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `service-account.json`, `secrets.json/.yaml/.yml`, chaves privadas (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*` etc.) e as pastas `.ssh/`, `.aws/`, `.gnupg/`, `.kube/` e `.docker/` não são lidos, não entram em `raw/` e não são enviados ao modelo. Outros arquivos sensíveis podem ser bloqueados com `openllm.excludeGlobs`.
- **Sem execução de scripts.** O projeto não usa scripts de terceiros em tempo de execução; as dependências são embutidas no pacote (`markdown-it`, `yaml`, `d3-force`).
- **Workspaces não confiáveis.** A extensão declara suporte a Restricted Mode porque só age por comando explícito do usuário e não executa código do workspace. O texto selecionado para geração e consulta vai ao provedor escolhido; a revisão semântica opcional envia páginas limitadas da wiki e caminhos de fontes, mas não lê nem envia os snapshots em `raw/sources/`. Use apenas pastas confiáveis ou um provedor aprovado pela sua organização.
- **Aviso antes de gerar.** A tela inicial e os resultados explicam que arquivos incluídos serão copiados para `raw/` e podem ser enviados ao provedor configurado. Revise a pasta e `openllm.excludeGlobs`; a exclusão de segredos é uma proteção por padrão, não uma garantia de que todo dado sensível será detectado.

## Riscos que você deve conhecer

- **Conteúdo gerado por IA pode errar.** Resumos, relações, riscos e respostas são rascunhos assistidos por IA; confira as fontes citadas antes de tomar decisões.
- **Prompt injection a partir de arquivos.** Os prompts tratam o conteúdo das fontes como dados e pedem ao modelo para ignorar instruções contidas neles, mas nenhum filtro é infalível. Evite gerar wikis a partir de fontes não confiáveis esperando imunidade total e revise o resultado.
- **Dados enviados ao provedor.** O conteúdo textual dos arquivos incluídos e as orientações em `schema.md`/`purpose.md` são enviados diretamente ao provedor de IA que você escolher, conforme a política de privacidade dele. Cada arquivo de orientação é limitado a 12 KiB. Modelos locais (Ollama, LM Studio) mantêm tudo na sua máquina.
- **`raw/sources/` é uma cópia local.** Ele guarda o texto dos arquivos incluídos. Não versione nem compartilhe a pasta `openllm-wiki/` se a pasta original tiver conteúdo sensível; ajuste `openllm.excludeGlobs` e o `.gitignore` do seu projeto.
- **Custo é responsabilidade do provedor escolhido.** O OpenLLM Wiki não cobra nem intermedeia pagamentos. A v0.3.0 não exibe estimativa de custo antes de gerar; use os limites de arquivos, caracteres e lotes, o cache e o botão Cancelar.
- **Ameaça local.** O confinamento não protege contra outro processo com a mesma conta do sistema que pode alterar livremente a pasta da wiki; use uma pasta confiável e permissões locais adequadas.

## Boas práticas recomendadas

1. Revise a pasta e configure `openllm.excludeGlobs` antes da primeira geração.
2. Não coloque chaves de API em `settings.json` nem em arquivos versionados; use apenas o campo do painel Ajustes.
3. Mantenha o VS Code e a extensão atualizados.
4. Se for versionar a wiki, verifique antes o conteúdo de `raw/` e `.openllm/`.
5. Em ambientes corporativos, prefira endpoints locais ou um provedor aprovado pela política da organização.
