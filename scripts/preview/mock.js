/*
 * Harness de pré-visualização do OpenLLM Wiki (somente para desenvolvimento/testes visuais).
 * Simula a extensão do VS Code: responde ao protocolo WebviewToExt com dados fictícios
 * de uma wiki sobre um sistema chamado "Pulse CRM".
 */
(function () {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario') || 'wiki';
  const now = '2026-12-17T14:32:00.000Z';
  const today = '2026-12-17';

  /* ------------------------------ Páginas ------------------------------- */

  const pageDefs = [
    ['overview', 'Pulse CRM — Visão geral', 'wiki/overview.md', 'Como o sistema de vendas e atendimento se organiza: módulos, dados, integrações e decisões.', [], ['overview', 'pulse-crm']],
    ['source', 'order-service.ts', 'wiki/sources/order-service.md', 'Orquestra criação, pagamento e cancelamento de pedidos com transições explícitas de estado.', ['src/orders/order-service.ts'], ['source', 'pedidos']],
    ['source', 'invoice-worker.ts', 'wiki/sources/invoice-worker.md', 'Consome a fila de faturas e emite notas fiscais de forma assíncrona e idempotente.', ['src/billing/invoice-worker.ts'], ['source', 'faturamento']],
    ['source', 'payment-gateway.ts', 'wiki/sources/payment-gateway.md', 'Integra Pix, cartão e boleto com chaves de idempotência e retentativas controladas.', ['src/payments/payment-gateway.ts'], ['source', 'pagamentos']],
    ['source', 'event-bus.ts', 'wiki/sources/event-bus.md', 'Publica e entrega eventos de domínio com garantia de pelo menos uma entrega.', ['src/events/event-bus.ts'], ['source', 'eventos']],
    ['source', 'http-server.ts', 'wiki/sources/http-server.md', 'Camada de entrada REST com autenticação, validação de contratos e rate limiting.', ['src/api/http-server.ts'], ['source', 'api']],
    ['source', 'customer.repository.ts', 'wiki/sources/customer-repository.md', 'Acesso ao cadastro de clientes, endereços e histórico de compras.', ['src/customers/customer.repository.ts'], ['source', 'clientes']],
    ['source', 'database.ts', 'wiki/sources/database.md', 'Conexões, migrações e transações do PostgreSQL usadas pelos repositórios.', ['src/infra/database.ts'], ['source', 'dados']],
    ['source', 'arquitetura.md', 'wiki/sources/arquitetura.md', 'Decisões de arquitetura, limites de contexto e o fluxo completo de um pedido.', ['docs/arquitetura.md'], ['source', 'arquitetura']],
    ['entity', 'Serviço de Pedidos', 'wiki/entities/servico-de-pedidos.md', 'Núcleo do domínio de vendas; coordena o estado do pedido e as regras de transição.', ['src/orders/order-service.ts', 'docs/arquitetura.md'], ['entity', 'dominio']],
    ['entity', 'Worker de Faturas', 'wiki/entities/worker-de-faturas.md', 'Processo assíncrono que transforma pedidos pagos em notas fiscais.', ['src/billing/invoice-worker.ts'], ['entity', 'faturamento']],
    ['entity', 'Gateway de Pagamento', 'wiki/entities/gateway-de-pagamento.md', 'Fronteira com adquirentes e bancos; concentra idempotência e retentativas.', ['src/payments/payment-gateway.ts'], ['entity', 'pagamentos']],
    ['entity', 'Barramento de Eventos', 'wiki/entities/barramento-de-eventos.md', 'Infraestrutura de publicação e entrega de eventos de domínio.', ['src/events/event-bus.ts'], ['entity', 'eventos']],
    ['entity', 'Servidor HTTP', 'wiki/entities/servidor-http.md', 'Ponto de entrada REST: autenticação, validação, rate limit e roteamento.', ['src/api/http-server.ts'], ['entity', 'api']],
    ['entity', 'Repositório de Clientes', 'wiki/entities/repositorio-de-clientes.md', 'Persistência e consulta de clientes, endereços e histórico.', ['src/customers/customer.repository.ts'], ['entity', 'clientes']],
    ['entity', 'PostgreSQL', 'wiki/entities/postgresql.md', 'Banco relacional principal, com transações e migrações versionadas.', ['src/infra/database.ts'], ['entity', 'dados']],
    ['entity', 'Fila de Faturas', 'wiki/entities/fila-de-faturas.md', 'Fila durável que desacopla a emissão de faturas do fluxo de checkout.', ['src/billing/invoice-worker.ts', 'docs/arquitetura.md'], ['entity', 'faturamento']],
    ['entity', 'Nota Fiscal', 'wiki/entities/nota-fiscal.md', 'Documento fiscal gerado após a confirmação do pagamento.', ['src/billing/invoice-worker.ts'], ['entity', 'faturamento']],
    ['entity', 'Cliente', 'wiki/entities/cliente.md', 'Pessoa física ou jurídica que realiza pedidos e recebe notas fiscais.', ['src/customers/customer.repository.ts'], ['entity', 'dominio']],
    ['entity', 'Pedido', 'wiki/entities/pedido.md', 'Agregado central de vendas: itens, valores, estado e histórico de transições.', ['src/orders/order-service.ts', 'docs/arquitetura.md'], ['entity', 'dominio']],
    ['entity', 'Evento de Domínio', 'wiki/entities/evento-de-dominio.md', 'Fato relevante do negócio publicado no barramento, como PedidoPago.', ['src/events/event-bus.ts'], ['entity', 'eventos']],
    ['concept', 'Arquitetura Orientada a Eventos', 'wiki/concepts/arquitetura-orientada-a-eventos.md', 'Serviços se comunicam por eventos de domínio para reduzir acoplamento.', ['docs/arquitetura.md', 'src/events/event-bus.ts'], ['concept', 'arquitetura']],
    ['concept', 'Saga de Pedido', 'wiki/concepts/saga-de-pedido.md', 'Sequência de etapas compensáveis que mantém pedido, pagamento e fatura consistentes.', ['src/orders/order-service.ts', 'docs/arquitetura.md'], ['concept', 'consistencia']],
    ['concept', 'Idempotência', 'wiki/concepts/idempotencia.md', 'Chaves de idempotência evitam cobranças e faturas duplicadas em retentativas.', ['src/payments/payment-gateway.ts', 'src/orders/order-service.ts'], ['concept', 'consistencia']],
    ['concept', 'Clean Architecture', 'wiki/concepts/clean-architecture.md', 'Separação entre domínio, aplicação e infraestrutura adotada nos módulos principais.', ['docs/arquitetura.md'], ['concept', 'arquitetura']],
    ['concept', 'Outbox Pattern', 'wiki/concepts/outbox-pattern.md', 'Eventos são gravados na mesma transação do dado e publicados depois.', ['src/billing/invoice-worker.ts', 'docs/arquitetura.md'], ['concept', 'consistencia']],
    ['concept', 'Rate Limiting', 'wiki/concepts/rate-limiting.md', 'Proteção do servidor HTTP contra abuso e picos de tráfego.', ['src/api/http-server.ts'], ['concept', 'api']],
    ['concept', 'Contrato de API', 'wiki/concepts/contrato-de-api.md', 'Especificação validada na borda que desacopla clientes da implementação interna.', ['src/api/http-server.ts', 'docs/arquitetura.md'], ['concept', 'api']],
    ['concept', 'Observabilidade', 'wiki/concepts/observabilidade.md', 'Logs estruturados, métricas e rastreamento distribuído dos fluxos críticos.', ['docs/arquitetura.md'], ['concept', 'operacao']],
    ['concept', 'Feature Flags', 'wiki/concepts/feature-flags.md', 'Alternância gradual de funcionalidades citada em uma nota antiga, ainda sem conexões com o restante da wiki.', [], ['concept', 'operacao']],
    ['synthesis', 'Fluxo de Checkout', 'wiki/synthesis/fluxo-de-checkout.md', 'O caminho de um pedido desde o carrinho até a nota fiscal, etapa por etapa.', ['src/orders/order-service.ts', 'src/billing/invoice-worker.ts'], ['synthesis', 'fluxo']],
    ['synthesis', 'Consistência entre Pagamento e Fatura', 'wiki/synthesis/consistencia-pagamento-fatura.md', 'Onde o sistema pode divergir e como a Saga e o Outbox reduzem o risco.', ['src/payments/payment-gateway.ts', 'src/billing/invoice-worker.ts'], ['synthesis', 'consistencia']],
    ['synthesis', 'Mapa de Acoplamentos', 'wiki/synthesis/mapa-de-acoplamentos.md', 'Quais módulos mudam juntos e onde vale criar fronteiras explícitas.', ['docs/arquitetura.md'], ['synthesis', 'arquitetura']],
    ['synthesis', 'Riscos e Lacunas', 'wiki/synthesis/riscos-e-lacunas.md', 'Pontos frágeis, dúvidas em aberto e o que observar antes de escalar.', ['docs/arquitetura.md'], ['synthesis', 'riscos']],
    ['query', 'Quais módulos são mais críticos para o checkout?', 'wiki/queries/modulos-criticos-checkout.md', 'Resposta arquivada que aponta Serviço de Pedidos, Gateway de Pagamento e Worker de Faturas como o núcleo do checkout.', ['src/orders/order-service.ts'], ['query', 'checkout']],
    ['query', 'Como o sistema evita cobranças duplicadas?', 'wiki/queries/como-evita-cobrancas-duplicadas.md', 'Resposta arquivada sobre chaves de idempotência, retentativas e o Outbox Pattern.', ['src/payments/payment-gateway.ts'], ['query', 'pagamentos']],
    ['index', 'Índice da Wiki', 'wiki/index.md', 'Catálogo de todas as páginas por categoria.', [], ['index']],
    ['log', 'Log de operações', 'wiki/log.md', 'Registro cronológico de ingestões, consultas e revisões.', [], ['log']]
  ];

  const pages = pageDefs.map(([type, title, path, summary, sources, tags], i) => ({
    path,
    title,
    slug: path.split('/').pop().replace(/\.md$/, ''),
    type,
    summary,
    tags,
    sources,
    updated: today,
    wordCount: 90 + ((i * 53) % 380),
    degree: 0
  }));
  const byTitle = new Map(pages.map((p) => [p.title, p]));
  const byPath = new Map(pages.map((p) => [p.path, p]));

  /* ------------------------------- Arestas ------------------------------- */

  const edgePairs = [
    ['Pulse CRM — Visão geral', 'Arquitetura Orientada a Eventos'],
    ['Pulse CRM — Visão geral', 'Serviço de Pedidos'],
    ['Pulse CRM — Visão geral', 'Fluxo de Checkout'],
    ['Pulse CRM — Visão geral', 'Mapa de Acoplamentos'],
    ['Pulse CRM — Visão geral', 'Riscos e Lacunas'],
    ['Pulse CRM — Visão geral', 'arquitetura.md'],
    ['order-service.ts', 'Serviço de Pedidos'],
    ['order-service.ts', 'Pedido'],
    ['order-service.ts', 'Saga de Pedido'],
    ['order-service.ts', 'Idempotência'],
    ['invoice-worker.ts', 'Worker de Faturas'],
    ['invoice-worker.ts', 'Fila de Faturas'],
    ['invoice-worker.ts', 'Nota Fiscal'],
    ['invoice-worker.ts', 'Outbox Pattern'],
    ['payment-gateway.ts', 'Gateway de Pagamento'],
    ['payment-gateway.ts', 'Idempotência'],
    ['event-bus.ts', 'Barramento de Eventos'],
    ['event-bus.ts', 'Arquitetura Orientada a Eventos'],
    ['event-bus.ts', 'Evento de Domínio'],
    ['http-server.ts', 'Servidor HTTP'],
    ['http-server.ts', 'Rate Limiting'],
    ['http-server.ts', 'Contrato de API'],
    ['customer.repository.ts', 'Repositório de Clientes'],
    ['customer.repository.ts', 'Cliente'],
    ['customer.repository.ts', 'PostgreSQL'],
    ['database.ts', 'PostgreSQL'],
    ['arquitetura.md', 'Clean Architecture'],
    ['arquitetura.md', 'Outbox Pattern'],
    ['arquitetura.md', 'Saga de Pedido'],
    ['arquitetura.md', 'Arquitetura Orientada a Eventos'],
    ['Serviço de Pedidos', 'Pedido'],
    ['Serviço de Pedidos', 'Gateway de Pagamento'],
    ['Serviço de Pedidos', 'Barramento de Eventos'],
    ['Serviço de Pedidos', 'Worker de Faturas'],
    ['Serviço de Pedidos', 'Saga de Pedido'],
    ['Serviço de Pedidos', 'Idempotência'],
    ['Serviço de Pedidos', 'Repositório de Clientes'],
    ['Serviço de Pedidos', 'Servidor HTTP'],
    ['Serviço de Pedidos', 'Fluxo de Checkout'],
    ['Serviço de Pedidos', 'Consistência entre Pagamento e Fatura'],
    ['Gateway de Pagamento', 'Idempotência'],
    ['Gateway de Pagamento', 'Pedido'],
    ['Gateway de Pagamento', 'Consistência entre Pagamento e Fatura'],
    ['Worker de Faturas', 'Fila de Faturas'],
    ['Worker de Faturas', 'Nota Fiscal'],
    ['Worker de Faturas', 'Outbox Pattern'],
    ['Worker de Faturas', 'Barramento de Eventos'],
    ['Worker de Faturas', 'Saga de Pedido'],
    ['Worker de Faturas', 'Consistência entre Pagamento e Fatura'],
    ['Barramento de Eventos', 'Arquitetura Orientada a Eventos'],
    ['Barramento de Eventos', 'Outbox Pattern'],
    ['Barramento de Eventos', 'Evento de Domínio'],
    ['Barramento de Eventos', 'Observabilidade'],
    ['Fila de Faturas', 'Outbox Pattern'],
    ['Fila de Faturas', 'Riscos e Lacunas'],
    ['Nota Fiscal', 'Pedido'],
    ['Nota Fiscal', 'Fluxo de Checkout'],
    ['Cliente', 'Pedido'],
    ['Cliente', 'Repositório de Clientes'],
    ['Cliente', 'Contrato de API'],
    ['Pedido', 'Saga de Pedido'],
    ['Pedido', 'Fluxo de Checkout'],
    ['PostgreSQL', 'Repositório de Clientes'],
    ['PostgreSQL', 'Clean Architecture'],
    ['Servidor HTTP', 'Rate Limiting'],
    ['Servidor HTTP', 'Contrato de API'],
    ['Servidor HTTP', 'Clean Architecture'],
    ['Repositório de Clientes', 'Clean Architecture'],
    ['Evento de Domínio', 'Arquitetura Orientada a Eventos'],
    ['Evento de Domínio', 'Outbox Pattern'],
    ['Arquitetura Orientada a Eventos', 'Clean Architecture'],
    ['Saga de Pedido', 'Outbox Pattern'],
    ['Saga de Pedido', 'Idempotência'],
    ['Clean Architecture', 'Mapa de Acoplamentos'],
    ['Contrato de API', 'Mapa de Acoplamentos'],
    ['Observabilidade', 'Riscos e Lacunas'],
    ['Riscos e Lacunas', 'Consistência entre Pagamento e Fatura'],
    ['Riscos e Lacunas', 'Mapa de Acoplamentos'],
    ['Fluxo de Checkout', 'Consistência entre Pagamento e Fatura'],
    ['Quais módulos são mais críticos para o checkout?', 'Fluxo de Checkout'],
    ['Quais módulos são mais críticos para o checkout?', 'Pulse CRM — Visão geral'],
    ['Como o sistema evita cobranças duplicadas?', 'Idempotência'],
    ['Como o sistema evita cobranças duplicadas?', 'Gateway de Pagamento']
  ];

  const edges = [];
  const adjacency = new Map(pages.map((p) => [p.path, new Set()]));
  edgePairs.forEach(([aTitle, bTitle], i) => {
    const a = byTitle.get(aTitle);
    const b = byTitle.get(bTitle);
    if (!a || !b) {
      return;
    }
    const mutual = i % 4 !== 0;
    edges.push({ id: `${a.path}->${b.path}`, source: a.path, target: b.path, weight: 1 + (i % 3 === 0 ? 1 : 0), mutual });
    adjacency.get(a.path).add(b.path);
    adjacency.get(b.path).add(a.path);
  });
  for (const p of pages) {
    p.degree = adjacency.get(p.path).size;
  }
  const graphNodes = pages
    .filter((p) => p.type !== 'index' && p.type !== 'log')
    .map((p) => ({ id: p.path, path: p.path, title: p.title, type: p.type, summary: p.summary, tags: p.tags, degree: p.degree, sourceCount: p.sources.length }));
  const graph = { nodes: graphNodes, edges: edges.filter((e) => graphNodes.some((n) => n.id === e.source) && graphNodes.some((n) => n.id === e.target)), generatedAt: now };

  /* ------------------------------ Conteúdo ------------------------------- */

  const bodies = {};
  bodies['wiki/overview.md'] = [
    '# Pulse CRM — Visão geral',
    '',
    '> **Síntese:** o Pulse CRM organiza vendas e faturamento em torno de três fluxos principais — **checkout**, **pagamento** e **emissão de notas fiscais** — conectados por eventos de domínio e protegidos por idempotência.',
    '',
    '## Como o sistema se organiza',
    '',
    'O sistema nasceu como um monólito modular e evoluiu para serviços separados por responsabilidade. A entrada acontece pelo [[Servidor HTTP]], que valida o [[Contrato de API]] e encaminha comandos ao [[Serviço de Pedidos]].',
    '',
    '| Camada | Módulos | Responsabilidade |',
    '| --- | --- | --- |',
    '| Entrada | [[Servidor HTTP]] | Autenticação, validação e [[Rate Limiting]] |',
    '| Domínio | [[Serviço de Pedidos]], [[Pedido]], [[Cliente]] | Regras de negócio e transições de estado |',
    '| Pagamentos | [[Gateway de Pagamento]] | Pix, cartão e boleto com [[Idempotência]] |',
    '| Faturamento | [[Worker de Faturas]], [[Fila de Faturas]] | Emissão assíncrona de [[Nota Fiscal]] |',
    '| Integração | [[Barramento de Eventos]] | Publicação de [[Evento de Domínio]] |',
    '| Dados | [[PostgreSQL]], [[Repositório de Clientes]] | Persistência e histórico |',
    '',
    '## Decisões que moldam o sistema',
    '',
    '- **[[Arquitetura Orientada a Eventos]]**: pedidos, pagamentos e faturas conversam por eventos, reduzindo o acoplamento direto entre os módulos.',
    '- **[[Saga de Pedido]]**: cada etapa do checkout tem uma compensação explícita caso a seguinte falhe.',
    '- **[[Outbox Pattern]]**: eventos são gravados na mesma transação do dado e publicados depois pelo [[Barramento de Eventos]].',
    '- **[[Clean Architecture]]**: o domínio não conhece HTTP, banco nem adquirente; as fronteiras aparecem em [[Mapa de Acoplamentos]].',
    '',
    '## Fluxo principal',
    '',
    '1. O cliente finaliza o carrinho e o [[Servidor HTTP]] cria um [[Pedido]] no [[Serviço de Pedidos]].',
    '2. O [[Gateway de Pagamento]] processa a cobrança com uma chave de [[Idempotência]].',
    '3. Um [[Evento de Domínio]] `PedidoPago` é publicado no [[Barramento de Eventos]].',
    '4. O [[Worker de Faturas]] consome a [[Fila de Faturas]] e emite a [[Nota Fiscal]].',
    '',
    'O passo a passo detalhado está em [[Fluxo de Checkout]].',
    '',
    '## Riscos e pontos de atenção',
    '',
    '- A [[Consistência entre Pagamento e Fatura]] depende do correto funcionamento da [[Saga de Pedido]] e do [[Outbox Pattern]].',
    '- Lacunas de [[Observabilidade]] dificultam diagnosticar atrasos na fila; veja [[Riscos e Lacunas]].',
    '- O [[Rate Limiting]] atual é local por instância; ainda não há limite compartilhado entre réplicas.',
    '',
    '## Por onde continuar',
    '',
    '- Entenda o caminho completo em [[Fluxo de Checkout]].',
    '- Veja o que pode dar errado em [[Consistência entre Pagamento e Fatura]].',
    '- Consulte as fontes originais em [[arquitetura.md]] e [[order-service.ts]].'
  ].join('\n');

  const genericBody = (p) => {
    const neighbors = Array.from(adjacency.get(p.path) || [])
      .map((path) => byPath.get(path))
      .filter(Boolean);
    const related = neighbors.filter((n) => n.type !== 'source').slice(0, 5);
    const srcs = neighbors.filter((n) => n.type === 'source').slice(0, 4);
    return [
      `# ${p.title}`,
      '',
      `> ${p.summary}`,
      '',
      '## Papel no sistema',
      '',
      `${p.summary} No Pulse CRM, este elemento aparece conectado a ${related.length} página(s) de conhecimento e a ${srcs.length} fonte(s) analisada(s).`,
      '',
      '- **Responsabilidade principal:** ' + p.summary,
      '- **Onde aparece:** ' + (p.sources.length ? p.sources.map((s) => '`' + s + '`').join(', ') : 'documentos e código analisados') + '.',
      '- **Relação com o checkout:** participa direta ou indiretamente do fluxo descrito em [[Fluxo de Checkout]].',
      '',
      '## Conexões',
      '',
      ...(related.length ? related.map((n) => `- [[${n.title}]] — ${n.summary}`) : ['- Sem conexões de conhecimento registradas ainda.']),
      '',
      '## Onde aparece',
      '',
      ...(srcs.length ? srcs.map((n) => `- [[${n.title}]] — ${n.summary}`) : ['- Nenhuma fonte vinculada diretamente.']),
      '',
      '## Observações',
      '',
      'Esta página foi compilada a partir das fontes listadas no frontmatter. Se você editar o Markdown manualmente, o grafo e os backlinks são atualizados na hora.'
    ].join('\n');
  };

  bodies['wiki/entities/servico-de-pedidos.md'] = [
    '# Serviço de Pedidos',
    '',
    '> **Entidade · Domínio:** núcleo do domínio de vendas. Coordena o estado do [[Pedido]] e as regras de transição entre criado, pago, faturado e cancelado.',
    '',
    '## Papel no sistema',
    '',
    'O [[Serviço de Pedidos]] é o orquestrador do [[Fluxo de Checkout]]. Ele recebe comandos do [[Servidor HTTP]], persiste o [[Pedido]] e aciona o [[Gateway de Pagamento]] quando necessário. Toda mudança de estado relevante publica um [[Evento de Domínio]] no [[Barramento de Eventos]].',
    '',
    '## Responsabilidades',
    '',
    '- Criar o [[Pedido]] com itens, valores e dados do [[Cliente]] em estado `CRIADO`.',
    '- Solicitar a cobrança ao [[Gateway de Pagamento]] com chave de [[Idempotência]] derivada do pedido.',
    '- Registrar a transição para `PAGO` e publicar `PedidoPago` via [[Outbox Pattern]].',
    '- Coordenar a [[Saga de Pedido]]: se a emissão da [[Nota Fiscal]] falhar, o pedido permanece `PAGO` e a fila é retentada.',
    '- Expor consultas de status para o [[Servidor HTTP]].',
    '',
    '## Decisões e padrões',
    '',
    '| Tema | Escolha | Motivo |',
    '| --- | --- | --- |',
    '| Consistência | [[Saga de Pedido]] orquestrada | Permite compensações explícitas sem transação distribuída |',
    '| Integração | Eventos via [[Outbox Pattern]] | Evita publicar evento sem persistir o dado |',
    '| Fronteiras | [[Clean Architecture]] | Mantém o domínio livre de detalhes de HTTP e banco |',
    '',
    '## Riscos e atenção',
    '',
    '- O cancelamento após `PAGO` depende do estorno no [[Gateway de Pagamento]]; a compensação é registrada na [[Saga de Pedido]].',
    '- A idempotência é garantida no serviço, mas o [[Gateway de Pagamento]] também precisa validar a mesma chave.',
    '',
    '## Onde aparece',
    '',
    '- [[order-service.ts]] — implementação principal do serviço e das transições de estado.',
    '- [[arquitetura.md]] — decisões de arquitetura e limites de contexto.',
    '- [[Quais módulos são mais críticos para o checkout?]] — resposta arquivada que destaca este módulo.'
  ].join('\n');

  bodies['wiki/concepts/arquitetura-orientada-a-eventos.md'] = [
    '# Arquitetura Orientada a Eventos',
    '',
    '> **Conceito · Arquitetura:** em vez de um módulo chamar diretamente o outro em cada etapa, fatos do negócio são publicados como [[Evento de Domínio]] e consumidos por quem interessa.',
    '',
    '## Como funciona no Pulse CRM',
    '',
    'O [[Serviço de Pedidos]] não chama o [[Worker de Faturas]] diretamente. Ele grava o evento `PedidoPago` na mesma transação do [[Pedido]] ([[Outbox Pattern]]) e o [[Barramento de Eventos]] entrega o evento à [[Fila de Faturas]].',
    '',
    '```ts',
    '// ordem-service.ts (resumo)',
    'await db.transaction(async (tx) => {',
    '  await orders.update(orderId, { status: "PAGO" }, tx);',
    '  await outbox.insert({ type: "PedidoPago", orderId }, tx);',
    '});',
    '```',
    '',
    '## Benefícios observados',
    '',
    '- **Desacoplamento:** novos consumidores, como [[Observabilidade]], podem assinar eventos sem alterar o [[Serviço de Pedidos]].',
    '- **Resiliência:** a [[Fila de Faturas]] absorve picos e retentativas.',
    '- **Rastreabilidade:** cada transição de estado deixa um evento correspondente.',
    '',
    '## Contrapartidas',
    '',
    '- Consistência eventual: a [[Nota Fiscal]] não aparece no mesmo instante que o pagamento.',
    '- Exige [[Idempotência]] nos consumidores, pois o [[Barramento de Eventos]] garante pelo menos uma entrega.',
    '- O diagnóstico de falhas depende de boa [[Observabilidade]]; veja [[Riscos e Lacunas]].',
    '',
    '## Conexões',
    '',
    '- [[Clean Architecture]] — mantém o domínio independente da infraestrutura de mensageria.',
    '- [[Outbox Pattern]] — garante que evento e dado sejam gravados juntos.',
    '- [[Saga de Pedido]] — coordena as etapas do checkout sobre os eventos.'
  ].join('\n');

  bodies['wiki/concepts/idempotencia.md'] = [
    '# Idempotência',
    '',
    '> **Conceito · Consistência:** uma operação idempotente pode ser repetida sem produzir efeito adicional. No Pulse CRM, é o que impede cobranças e notas fiscais duplicadas.',
    '',
    '## Onde aparece',
    '',
    '### No [[Gateway de Pagamento]]',
    '',
    'Toda cobrança envia uma chave de idempotência estável, derivada do identificador do [[Pedido]] e da tentativa de pagamento. Se a rede falhar e o cliente tentar de novo, o adquirente devolve o mesmo resultado em vez de cobrar duas vezes.',
    '',
    '### No [[Worker de Faturas]]',
    '',
    'O consumo da [[Fila de Faturas]] usa o identificador do evento como chave. Se a mensagem for reentregue, a [[Nota Fiscal]] já existente é reaproveitada.',
    '',
    '### No [[Serviço de Pedidos]]',
    '',
    'Comandos repetidos do [[Servidor HTTP]] para o mesmo [[Pedido]] não criam transições duplicadas; a [[Saga de Pedido]] ignora etapas já concluídas.',
    '',
    '## Exemplo',
    '',
    '```ts',
    '// payment-gateway.ts (resumo)',
    'const key = `order:${order.id}:attempt:${attempt}`;',
    'return gateway.charge({ amount: order.total, idempotencyKey: key });',
    '```',
    '',
    '## Limites',
    '',
    '- A chave precisa ser estável entre retentativas; gerar um UUID novo a cada tentativa anula a proteção.',
    '- O [[Barramento de Eventos]] entrega pelo menos uma vez, então todo consumidor precisa ser idempotente.',
    '- Não cobre efeitos colaterais externos fora do [[Gateway de Pagamento]] e do [[Worker de Faturas]].'
  ].join('\n');

  bodies['wiki/synthesis/fluxo-de-checkout.md'] = [
    '# Fluxo de Checkout',
    '',
    '> **Síntese:** o checkout atravessa quatro módulos e três mecanismos de consistência. Este é o caminho feliz e os pontos em que ele pode parar.',
    '',
    '## Linha do tempo',
    '',
    '| Etapa | Módulo | Estado do pedido | Proteção |',
    '| --- | --- | --- | --- |',
    '| 1. Criação | [[Servidor HTTP]] → [[Serviço de Pedidos]] | `CRIADO` | [[Contrato de API]] + [[Rate Limiting]] |',
    '| 2. Cobrança | [[Gateway de Pagamento]] | `AGUARDANDO_PAGAMENTO` | [[Idempotência]] |',
    '| 3. Confirmação | [[Serviço de Pedidos]] + [[Outbox Pattern]] | `PAGO` | [[Saga de Pedido]] |',
    '| 4. Emissão | [[Worker de Faturas]] + [[Fila de Faturas]] | `FATURADO` | Reentrega idempotente |',
    '',
    '## O que acontece se algo falhar',
    '',
    '- **Pagamento recusado:** o [[Pedido]] permanece `AGUARDANDO_PAGAMENTO` e pode ser retentado com a mesma chave.',
    '- **Falha ao publicar evento:** o registro na outbox permanece pendente e o [[Barramento de Eventos]] reenvia.',
    '- **Falha na [[Nota Fiscal]]:** a [[Fila de Faturas]] retenta; se o erro for definitivo, a [[Saga de Pedido]] marca revisão manual.',
    '',
    '## Ligações',
    '',
    '- [[Consistência entre Pagamento e Fatura]] aprofunda o trecho mais delicado.',
    '- [[Pulse CRM — Visão geral]] apresenta o sistema inteiro.'
  ].join('\n');

  bodies['wiki/sources/order-service.md'] = [
    '# order-service.ts',
    '',
    '> **Fonte · Código:** orquestra criação, pagamento e cancelamento de pedidos com transições explícitas de estado.',
    '',
    '## Resumo',
    '',
    'Arquivo central do domínio de vendas. Implementa o [[Serviço de Pedidos]] e concentra as regras de transição do [[Pedido]], a chamada ao [[Gateway de Pagamento]] e a gravação de eventos via [[Outbox Pattern]].',
    '',
    '## Pontos-chave',
    '',
    '- Expõe `createOrder`, `markPaid` e `cancelOrder` com validação de estado.',
    '- Usa transação única para atualizar o [[Pedido]] e inserir o evento na outbox.',
    '- Deriva a chave de [[Idempotência]] do pedido e da tentativa de pagamento.',
    '- Registra logs estruturados consumidos por [[Observabilidade]].',
    '',
    '## Entidades e conceitos relacionados',
    '',
    '[[Serviço de Pedidos]] · [[Pedido]] · [[Saga de Pedido]] · [[Idempotência]] · [[Outbox Pattern]]',
    '',
    '## Fonte original',
    '',
    '`src/orders/order-service.ts` — retrato imutável em `raw/sources/src/orders/order-service.ts`.'
  ].join('\n');

  bodies['wiki/queries/como-evita-cobrancas-duplicadas.md'] = [
    '# Como o sistema evita cobranças duplicadas?',
    '',
    '> **Consulta arquivada:** resposta gerada a partir da wiki em 17/12/2026.',
    '',
    'O Pulse CRM combina três proteções para evitar cobranças duplicadas:',
    '',
    '1. **Chave de idempotência no [[Gateway de Pagamento]]** — cada tentativa de cobrança usa uma chave estável derivada do [[Pedido]]; retentativas devolvem o mesmo resultado em vez de criar nova cobrança ([[Idempotência]]).',
    '2. **Transição de estado protegida no [[Serviço de Pedidos]]** — comandos repetidos do [[Servidor HTTP]] não regridem nem duplicam o estado do [[Pedido]].',
    '3. **Consumo idempotente no [[Worker de Faturas]]** — a [[Fila de Faturas]] pode reentregar mensagens, mas a [[Nota Fiscal]] é reaproveitada pelo identificador do evento.',
    '',
    'A descrição completa está em [[Consistência entre Pagamento e Fatura]].'
  ].join('\n');

  function contentFor(path) {
    const meta = byPath.get(path);
    if (!meta) {
      return null;
    }
    const neighbors = Array.from(adjacency.get(path) || []);
    return {
      ...meta,
      body: bodies[path] || genericBody(meta),
      backlinks: neighbors,
      outbound: neighbors
    };
  }

  /* ---------------------------- Config/execução --------------------------- */

  const baseSettings = {
    provider: 'openai',
    vscodeModel: '',
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    anthropic: { baseUrl: 'https://api.anthropic.com', model: '' },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: '' },
    outputLanguage: 'pt-BR',
    temperature: 0.2,
    maxOutputTokens: 4096,
    maxFiles: 300,
    maxFileBytes: 524288,
    maxFileChars: 24000,
    maxTotalChars: 1200000,
    batchChars: 48000,
    excludeGlobs: [],
    wikiFolderName: 'openllm-wiki',
    outputRoot: '',
    secretStatus: { 'vscode-lm': false, openai: true, anthropic: false, gemini: false }
  };

  const kb = {
    kbPath: 'C:/projetos/pulse-crm/openllm-wiki',
    name: 'openllm-wiki',
    sourceRoot: 'C:/projetos/pulse-crm',
    sourceFolderName: 'pulse-crm',
    domain: 'software',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: now,
    pageCount: pages.length
  };

  const result = {
    ok: true,
    cancelled: false,
    kbPath: kb.kbPath,
    sourceRoot: kb.sourceRoot,
    folderName: 'pulse-crm',
    domain: 'software',
    provider: 'openai',
    model: 'gpt-4o-mini',
    startedAt: '2026-12-17T14:30:23.000Z',
    finishedAt: now,
    durationMs: 97000,
    filesScanned: 214,
    filesIncluded: 182,
    filesSkipped: 32,
    filesAnalyzed: 126,
    filesCached: 56,
    batchesTotal: 8,
    batchesAnalyzed: 5,
    batchesCached: 3,
    charsIncluded: 962340,
    rawSnapshots: 182,
    pagesTotal: pages.length,
    counts: { overview: 1, sources: 8, entities: 12, concepts: 9, synthesis: 4, queries: 2 },
    links: graph.edges.length,
    orphans: 1,
    topHubs: [
      { title: 'Serviço de Pedidos', degree: 11, type: 'entity' },
      { title: 'Worker de Faturas', degree: 9, type: 'entity' },
      { title: 'Pulse CRM — Visão geral', degree: 7, type: 'overview' },
      { title: 'Gateway de Pagamento', degree: 6, type: 'entity' },
      { title: 'Barramento de Eventos', degree: 6, type: 'entity' },
      { title: 'Idempotência', degree: 6, type: 'concept' }
    ],
    keyFindings: [
      'O checkout é orquestrado pelo Serviço de Pedidos e depende de idempotência ponta a ponta entre pagamento e faturamento.',
      'A arquitetura orientada a eventos com Outbox Pattern desacopla a emissão de notas fiscais, mas introduz consistência eventual.',
      'Saga de Pedido é o principal mecanismo de compensação; falhas definitivas na fila ainda exigem revisão manual.',
      'Rate Limiting e Observabilidade são pontos de amadurecimento antes de escalar horizontalmente.'
    ],
    risks: [
      'Rate limiting local por instância não protege o sistema quando houver múltiplas réplicas do Servidor HTTP.',
      'A rastreabilidade entre pagamento e nota fiscal depende de logs correlacionados, hoje parciais.',
      'Não há alerta automático para mensagens paradas na Fila de Faturas.'
    ],
    openQuestions: [
      'Qual é o prazo máximo aceitável entre pagamento confirmado e nota fiscal emitida?',
      'O cancelamento após faturamento exige nota de devolução? Quem é o responsável?',
      'Como o rate limiting será compartilhado entre instâncias?'
    ],
    suggestedQuestions: [
      'Como funciona a Saga de Pedido quando a emissão da nota falha?',
      'Quais são os pontos únicos de falha do checkout?',
      'Por que o Outbox Pattern foi escolhido em vez de publicar direto no barramento?',
      'O que precisa mudar para escalar o Servidor HTTP horizontalmente?'
    ],
    warnings: [],
    skippedReasons: [
      { reason: 'binary', count: 12 },
      { reason: 'too-large', count: 4 },
      { reason: 'lockfile', count: 3 },
      { reason: 'excluded', count: 13 }
    ],
    reused: false
  };

  const baseRun = {
    id: 'run-2026-12-17-1430',
    status: 'done',
    stage: 'done',
    stageLabel: 'Concluído',
    percent: 100,
    message: 'Wiki gerada com sucesso.',
    startedAt: result.startedAt,
    finishedAt: now,
    batches: { total: 8, current: 8, cached: 3, analyzed: 5 },
    logs: [
      { time: '2026-12-17T14:30:24.000Z', level: 'info', message: 'Varredura concluída: 214 arquivos encontrados em pulse-crm.' },
      { time: '2026-12-17T14:30:26.000Z', level: 'info', message: '182 fontes congeladas em raw/ (32 ignoradas por regras e limites).' },
      { time: '2026-12-17T14:30:27.000Z', level: 'info', message: '8 lotes montados; 3 reaproveitados do cache.' },
      { time: '2026-12-17T14:30:29.000Z', level: 'success', message: 'Lote 1/8 analisado (order-service.ts, pedido.ts, checkout.ts...).' },
      { time: '2026-12-17T14:31:04.000Z', level: 'success', message: 'Lote 2/8 analisado (payment-gateway.ts, idempotencia.ts...).' },
      { time: '2026-12-17T14:31:40.000Z', level: 'success', message: 'Lote 3/8 analisado (invoice-worker.ts, fila de faturas...).' },
      { time: '2026-12-17T14:32:00.000Z', level: 'success', message: 'Síntese geral concluída: 4 temas, 4 descobertas principais.' },
      { time: '2026-12-17T14:32:15.000Z', level: 'success', message: `Wiki escrita: ${pages.length} páginas e ${graph.edges.length} conexões.` }
    ],
    result,
    error: null
  };

  function runningRun(percent, stage, stageLabel, message, batchCurrent) {
    return {
      ...baseRun,
      status: 'running',
      stage,
      stageLabel,
      percent,
      message,
      batches: { total: 8, current: batchCurrent, cached: 3, analyzed: Math.max(0, batchCurrent - 3) },
      logs: baseRun.logs.slice(0, Math.max(3, Math.min(baseRun.logs.length, 4 + batchCurrent))),
      result: null,
      error: null,
      finishedAt: null
    };
  }

  const askAnswer = [
    'O Pulse CRM evita cobranças duplicadas com **três camadas de proteção** que se reforçam:',
    '',
    '1. **Chave de idempotência no [[Gateway de Pagamento]]** — cada tentativa usa uma chave estável derivada do [[Pedido]]; retentativas devolvem o mesmo resultado em vez de gerar nova cobrança.',
    '2. **Transições protegidas no [[Serviço de Pedidos]]** — comandos repetidos do [[Servidor HTTP]] não duplicam nem regridem o estado do [[Pedido]].',
    '3. **Consumo idempotente no [[Worker de Faturas]]** — a [[Fila de Faturas]] pode reentregar mensagens, mas a [[Nota Fiscal]] é reaproveitada pelo identificador do evento.',
    '',
    '> **Ponto de atenção:** a proteção só funciona se a chave de [[Idempotência]] for reaproveitada entre retentativas. Gerar uma chave nova a cada tentativa anula o mecanismo.',
    '',
    'Detalhes completos estão em [[Consistência entre Pagamento e Fatura]] e [[Idempotência]].'
  ].join('\n');

  const askSources = [
    { path: 'wiki/concepts/idempotencia.md', title: 'Idempotência' },
    { path: 'wiki/entities/gateway-de-pagamento.md', title: 'Gateway de Pagamento' },
    { path: 'wiki/synthesis/consistencia-pagamento-fatura.md', title: 'Consistência entre Pagamento e Fatura' },
    { path: 'wiki/entities/worker-de-faturas.md', title: 'Worker de Faturas' }
  ];

  const lintReport = {
    generatedAt: now,
    pages: pages.length - 2,
    links: graph.edges.length,
    orphans: [{ path: 'wiki/concepts/feature-flags.md', title: 'Feature Flags' }],
    brokenLinks: [{ path: 'wiki/synthesis/riscos-e-lacunas.md', title: 'Riscos e Lacunas', target: 'Plano de Escala' }],
    withoutSources: [
      { path: 'wiki/entities/fila-de-faturas.md', title: 'Fila de Faturas' },
      { path: 'wiki/synthesis/riscos-e-lacunas.md', title: 'Riscos e Lacunas' }
    ],
    contradictions: [
      {
        about: 'Garantia de entrega de eventos',
        description: 'O documento de arquitetura fala em "exatamente uma vez", mas event-bus.ts implementa entrega pelo menos uma vez com idempotência no consumidor.',
        sources: ['docs/arquitetura.md', 'src/events/event-bus.ts']
      }
    ],
    suggestedQuestions: [
      'O rate limiting local ainda é suficiente com duas instâncias do Servidor HTTP?',
      'Quem é o dono da fila de faturas em caso de mensagens paradas?',
      'O documento de arquitetura deve ser atualizado para refletir entrega pelo menos uma vez?'
    ],
    ok: false,
    reportPath: '.openllm/lint.md'
  };

  /* ------------------------------ Protocolo ------------------------------ */

  let savedState;
  const sent = [];
  const api = {
    postMessage(message) {
      sent.push(message);
      handleFromWebview(message);
    },
    getState() {
      return savedState;
    },
    setState(next) {
      savedState = next;
    }
  };
  window.acquireVsCodeApi = () => api;

  function post(message) {
    window.postMessage(message, '*');
  }

  function buildInitialPage(tab) {
    if (tab === 'wiki') {
      return contentFor('wiki/overview.md');
    }
    return null;
  }

  function buildInit() {
    if (scenario === 'empty') {
      return {
        kb: null,
        pages: [],
        graph: { nodes: [], edges: [], generatedAt: now },
        run: { ...baseRun, id: '', status: 'idle', stage: 'idle', stageLabel: 'Ocioso', percent: 0, message: '', logs: [], result: null, finishedAt: null, startedAt: null },
        result: null,
        settings: { ...baseSettings, provider: 'vscode-lm', vscodeModel: '', secretStatus: { 'vscode-lm': false, openai: false, anthropic: false, gemini: false } },
        initialTab: 'wiki',
        initialPage: null,
        initialAsk: null,
        extensionVersion: '0.1.0'
      };
    }
    let initialTab = scenario === 'graph' || scenario === 'overlay' ? 'graph' : scenario === 'settings' ? 'settings' : scenario === 'running' || scenario === 'done' || scenario === 'result' ? 'result' : 'wiki';
    let run = { ...baseRun, result: null };
    let resultPayload = null;
    if (scenario === 'running') {
      run = runningRun(47, 'analyze', 'Análise por lotes', 'Analisando lote 5 de 8: payment-gateway.ts, idempotencia.ts, saga.ts…', 5);
    } else if (scenario === 'done' || scenario === 'result') {
      initialTab = 'result';
      run = { ...baseRun };
      resultPayload = result;
    } else if (scenario === 'overlay') {
      initialTab = 'result';
      run = runningRun(18, 'analyze', 'Análise por lotes', 'Analisando lote 2 de 8…', 2);
    }
    const initialPage = initialTab === 'wiki' ? contentFor('wiki/overview.md') : null;
    const initialAsk =
      scenario === 'ask'
        ? { phase: 'done', question: 'Como o sistema evita cobranças duplicadas?', answer: askAnswer, sources: askSources }
        : null;
    return {
      kb,
      pages,
      graph,
      run,
      result: resultPayload,
      settings: baseSettings,
      initialTab,
      initialPage,
      initialAsk,
      extensionVersion: '0.1.0'
    };
  }

  let tickTimer = null;
  function simulateRun() {
    if (tickTimer) {
      clearInterval(tickTimer);
    }
    const steps = [
      [6, 'scan', 'Varredura', 'Lendo a pasta pulse-crm e aplicando limites e exclusões…', 0, 300],
      [14, 'extract', 'Fontes brutas', 'Congelando 182 fontes em raw/ e montando o manifesto…', 0, 700],
      [24, 'analyze', 'Análise por lotes', 'Analisando lote 1 de 8: order-service.ts, pedido.ts, checkout.ts…', 1, 1100],
      [42, 'analyze', 'Análise por lotes', 'Analisando lote 4 de 8: payment-gateway.ts, idempotencia.ts…', 4, 1600],
      [58, 'analyze', 'Análise por lotes', 'Analisando lote 6 de 8: invoice-worker.ts, fila-de-faturas.ts…', 6, 2100],
      [74, 'synthesize', 'Síntese geral', 'Cruzando entidades, conceitos e relações em uma visão geral…', 8, 2600],
      [88, 'write', 'Páginas da wiki', 'Escrevendo 35 páginas, índice e log…', 8, 3100],
      [95, 'graph', 'Grafo e conexões', 'Calculando links, backlinks, hubs e órfãos…', 8, 3500]
    ];
    post({ type: 'wikiUpdated', kb, pages, graph });
    let i = 0;
    const nextStep = () => {
      if (i >= steps.length) {
        clearInterval(tickTimer);
        tickTimer = null;
        const finished = { ...baseRun, result };
        post({ type: 'run', run: finished });
        return;
      }
      const [, stage, stageLabel, message, batch] = steps[i];
      post({ type: 'run', run: runningRun(steps[i][0], stage, stageLabel, message, batch) });
      i += 1;
      const delay = i === 1 ? 300 : 650;
      tickTimer = window.setTimeout(nextStep, delay);
    };
    window.setTimeout(nextStep, 200);
  }

  function handleFromWebview(message) {
    if (!message || typeof message !== 'object') {
      return;
    }
    switch (message.type) {
      case 'ready': {
        const init = buildInit();
        window.__previewData = init;
        // Pequeno atraso para o listener do app já estar registrado.
        window.setTimeout(() => post({ type: 'init', payload: buildInit() }), 30);
        if (scenario === 'overlay') {
          window.setTimeout(() => simulateRun(), 250);
        }
        break;
      }
      case 'openPage': {
        const page = contentFor(message.path);
        if (page) {
          window.setTimeout(() => post({ type: 'page', page }), 30);
        }
        break;
      }
      case 'ask': {
        window.setTimeout(() => {
          post({ type: 'ask', payload: { phase: 'loading', question: message.question } });
        }, 10);
        window.setTimeout(() => {
          post({ type: 'ask', payload: { phase: 'done', question: message.question, answer: askAnswer, sources: askSources } });
        }, 900);
        break;
      }
      case 'saveAnswer': {
        window.setTimeout(() => {
          post({
            type: 'ask',
            payload: {
              phase: 'done',
              question: message.question,
              answer: message.answer,
              sources: askSources,
              savedPath: 'wiki/queries/como-o-sistema-evita-cobrancas-duplicadas.md'
            }
          });
        }, 350);
        break;
      }
      case 'lint': {
        window.setTimeout(() => post({ type: 'lint', report: lintReport }), 120);
        break;
      }
      case 'listModels': {
        const modelsByProvider = {
          openai: [
            { id: 'gpt-4o-mini', label: 'gpt-4o-mini', details: 'OpenAI' },
            { id: 'gpt-4o', label: 'gpt-4o', details: 'OpenAI' },
            { id: 'deepseek-chat', label: 'deepseek-chat', details: 'DeepSeek' },
            { id: 'llama3.1:8b', label: 'llama3.1:8b', details: 'Ollama local' }
          ],
          anthropic: [
            { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5', details: 'Anthropic' },
            { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5', details: 'Anthropic' }
          ],
          gemini: [
            { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash', details: 'Google' },
            { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro', details: 'Google' }
          ],
          'vscode-lm': []
        };
        window.setTimeout(() => {
          if (message.provider === 'vscode-lm') {
            post({ type: 'models', provider: 'vscode-lm', models: [], error: 'Nenhum modelo disponível no VS Code. Instale ou ative uma extensão de chat com IA ou escolha outro provedor.' });
          } else {
            post({ type: 'models', provider: message.provider, models: modelsByProvider[message.provider] || [] });
          }
        }, 350);
        break;
      }
      case 'testConnection': {
        window.setTimeout(() => {
          const model = message.provider === 'openai' ? baseSettings.openai.model : message.provider;
          post({ type: 'testResult', ok: true, message: `Conexão bem-sucedida com ${model || 'o modelo'} em 842 ms.`, model });
        }, 700);
        break;
      }
      case 'saveSettings': {
        const req = message.request || {};
        const next = { ...baseSettings, secretStatus: { ...baseSettings.secretStatus } };
        if (req.provider) next.provider = req.provider;
        if (req.vscodeModel !== undefined) next.vscodeModel = req.vscodeModel;
        for (const prov of ['openai', 'anthropic', 'gemini']) {
          if (req[prov]) {
            next[prov] = { ...next[prov], ...req[prov] };
          }
          if (req.apiKeys && req.apiKeys[prov]) {
            next.secretStatus[prov] = true;
          }
          if (req.clearKeys && req.clearKeys.includes(prov)) {
            next.secretStatus[prov] = false;
          }
        }
        if (req.outputLanguage) next.outputLanguage = req.outputLanguage;
        if (typeof req.temperature === 'number') next.temperature = req.temperature;
        if (typeof req.wikiFolderName === 'string') next.wikiFolderName = req.wikiFolderName;
        if (typeof req.outputRoot === 'string') next.outputRoot = req.outputRoot;
        Object.assign(baseSettings, next);
        window.setTimeout(() => post({ type: 'settings', settings: baseSettings }), 250);
        break;
      }
      case 'startRun': {
        window.setTimeout(() => simulateRun(), 50);
        break;
      }
      case 'cancelRun': {
        if (tickTimer) {
          clearTimeout(tickTimer);
          clearInterval(tickTimer);
          tickTimer = null;
        }
        window.setTimeout(() => {
          post({
            type: 'run',
            run: { ...baseRun, status: 'cancelled', stage: 'analyze', stageLabel: 'Análise por lotes', percent: 42, result: null, message: 'Execução cancelada.', error: null, finishedAt: now }
          });
        }, 150);
        break;
      }
      case 'closeWiki': {
        window.setTimeout(() => {
          post({ type: 'wikiUpdated', kb: null, pages: [], graph: { nodes: [], edges: [], generatedAt: now } });
          post({ type: 'tab', tab: 'wikis' });
          post({ type: 'notice', kind: 'success', message: 'Wiki fechada. Escolha outra wiki ou analise uma nova pasta.' });
          post({ type: 'activity', id: 'closeWiki', done: true });
        }, 400);
        break;
      }
      case 'openInEditor':
      case 'openExternal':
      case 'openKbFolder':
      case 'openSettings':
      case 'generateWiki':
      case 'refresh':
        break;
      default:
        break;
    }
  }

  window.__preview = {
    post,
    sent,
    scenario,
    result,
    baseRun,
    contentFor,
    runningRun,
    simulateRun,
    pages,
    graph,
    kb,
    baseSettings,
    lintReport,
    askAnswer,
    askSources
  };
})();
