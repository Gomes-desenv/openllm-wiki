// Servidor HTTP local compatível com OpenAI, usado pelas suítes de integração.
// Roda dentro do processo do Extension Host, em 127.0.0.1, sem chaves e sem rede externa.
// A extensão conversa com ele pelo caminho real (fetch), então nenhum gancho de teste é necessário em src/.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename } from 'node:path';

export interface RecordedHttpRequest {
  index: number;
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  at: number;
}

export type FakeMode = 'ok' | 'http-401' | 'http-403' | 'http-429' | 'http-500' | 'http-503' | 'invalid-json' | 'no-content' | 'hang';

export interface ParsedPromptFile {
  id: string;
  path: string;
}

export interface FakeBehavior {
  batches?: (request: RecordedHttpRequest, files: ParsedPromptFile[]) => unknown;
  synthesis?: (request: RecordedHttpRequest, prompt: string) => unknown;
  query?: (request: RecordedHttpRequest, prompt: string) => string;
}

const MODELS = [
  { id: 'openllm-fake-model', object: 'model', owned_by: 'openllm-qa' },
  { id: 'openllm-fake-model-2', object: 'model', owned_by: 'openllm-qa' }
];

const FILE_MARKER = /===\s*ARQUIVO\s*\[(F\d+)\]:\s*(.+?)\s*===/g;
const PLACEHOLDER_PATHS = new Set(['caminho', '<caminho>', 'caminho/relativo', 'path', 'arquivo']);

/** Extrai os arquivos delimitados no prompt no formato "=== ARQUIVO [F1]: caminho ===". */
export function parsePromptFiles(prompt: string): ParsedPromptFile[] {
  const out: ParsedPromptFile[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  FILE_MARKER.lastIndex = 0;
  while ((match = FILE_MARKER.exec(prompt)) !== null) {
    const id = match[1];
    const path = match[2].trim();
    if (!id || PLACEHOLDER_PATHS.has(path.toLowerCase())) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, path });
  }
  return out;
}

function extractUserPrompt(body: any): string {
  const messages: any[] = Array.isArray(body?.messages) ? body.messages : [];
  return messages
    .filter((m) => m && m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => p?.text ?? '').join('') : ''))
    .join('\n');
}

/** Heurística para classificar a chamada: lote (tem marcadores de arquivo), síntese ou consulta. */
export function classifyPrompt(prompt: string): 'batch' | 'synthesis' | 'query' {
  if (parsePromptFiles(prompt).length > 0) return 'batch';
  if (/overview_markdown|\bsíntese\b|\bsynthesis\b/i.test(prompt)) return 'synthesis';
  return 'query';
}

export function defaultBatchResponse(files: ParsedPromptFile[]): unknown {
  const ids = files.map((f) => `[${f.id}]`);
  return {
    sources: files.map((f) => ({
      id: `[${f.id}]`,
      title: basename(f.path),
      summary: `Resumo simulado de ${f.path}.`,
      key_points: [`Ponto principal de ${f.path}.`, `Detalhe secundário de ${f.path}.`],
      importance: 3
    })),
    entities: [
      {
        name: 'Sistema de exemplo',
        kind: 'product',
        description: 'Entidade simulada que representa o projeto analisado.',
        details: ['Gerada pelo servidor falso de QA.'],
        sources: ids
      }
    ],
    concepts: [
      {
        name: 'Fluxo principal',
        kind: 'topic',
        description: 'Conceito simulado do funcionamento do projeto.',
        details: ['Conectado à entidade principal.'],
        sources: ids
      }
    ],
    relations: [
      {
        from: 'Sistema de exemplo',
        from_kind: 'entity',
        to: 'Fluxo principal',
        to_kind: 'concept',
        type: 'contains',
        description: 'O sistema contém o fluxo principal.',
        sources: ids
      }
    ],
    contradictions: [],
    open_questions: ['O que ainda não está documentado?']
  };
}

export function defaultSynthesisResponse(): unknown {
  return {
    overview_markdown:
      '# Visão geral\n\nO projeto foi analisado pelo servidor falso de QA. A entidade [[Sistema de exemplo]] se conecta ao conceito [[Fluxo principal]].\n\nUm link inválido, [[Página Inexistente de QA]], deve virar texto simples.\n\n## Destaques\n\n- Ponto um.\n- Ponto dois.',
    themes: [
      { title: 'Arquitetura', summary: 'Como as partes se conectam.', markdown: '# Arquitetura\n\nO [[Sistema de exemplo]] contém o [[Fluxo principal]].' },
      { title: 'Riscos', summary: 'Pontos de atenção.', markdown: '# Riscos\n\nAinda não há persistência durável.' }
    ],
    key_findings: ['Descoberta simulada 1.', 'Descoberta simulada 2.', 'Descoberta simulada 3.'],
    risks: ['Risco simulado.'],
    open_questions: ['Pergunta simulada?'],
    suggested_questions: ['Como o sistema funciona?', 'O que é o fluxo principal?', 'Quais são os riscos?']
  };
}

export const DEFAULT_QUERY_ANSWER = 'Resposta simulada da consulta. Veja [[Sistema de exemplo]] e [[Fluxo principal]].';

export class FakeOpenAiServer {
  requests: RecordedHttpRequest[] = [];
  mode: FakeMode = 'ok';
  behavior: FakeBehavior = {};
  port = 0;

  private server: Server | null = null;
  private readonly sockets = new Set<import('node:net').Socket>();

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  get chatRequests(): RecordedHttpRequest[] {
    return this.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/chat/completions'));
  }

  reset(): void {
    this.requests = [];
    this.mode = 'ok';
    this.behavior = {};
  }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    this.server = createServer((req, res) => this.handle(req, res));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    // Não impede o Extension Host de encerrar se uma suíte falhar antes da limpeza.
    this.server.unref();
    this.port = (this.server.address() as AddressInfo).port;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const url = (req.url ?? '/').split('?')[0] ?? '/';
      const recorded: RecordedHttpRequest = {
        index: this.requests.length,
        method: (req.method ?? 'GET').toUpperCase(),
        url,
        headers: req.headers,
        body,
        at: Date.now()
      };
      this.requests.push(recorded);

      try {
        if (recorded.method === 'GET' && url.endsWith('/models')) {
          this.sendJson(res, 200, { object: 'list', data: MODELS });
          return;
        }
        if (recorded.method === 'POST' && url.endsWith('/chat/completions')) {
          this.handleChat(recorded, res);
          return;
        }
        this.sendJson(res, 404, { error: { message: `Rota não simulada: ${recorded.method} ${url}` } });
      } catch (error) {
        this.sendJson(res, 500, { error: { message: `Falha interna do servidor falso: ${String(error)}` } });
      }
    });
  }

  private handleChat(recorded: RecordedHttpRequest, res: ServerResponse): void {
    switch (this.mode) {
      case 'hang':
        // mantém a conexão aberta até stop() ou o cliente abortar
        return;
      case 'http-401':
      case 'http-403':
      case 'http-429':
      case 'http-500':
      case 'http-503': {
        const status = Number(this.mode.slice(5));
        this.sendJson(res, status, { error: { message: `Erro simulado ${status}.`, type: 'fake_error' } });
        return;
      }
      case 'invalid-json':
        this.sendJson(res, 200, { choices: [{ index: 0, message: { role: 'assistant', content: 'Desculpe, não consegui gerar JSON desta vez.' } }] });
        return;
      case 'no-content':
        this.sendJson(res, 200, { choices: [{ index: 0, message: { role: 'assistant' } }] });
        return;
      default:
        break;
    }

    const prompt = extractUserPrompt(recorded.body);
    const kind = classifyPrompt(prompt);
    let content: string;
    if (kind === 'batch') {
      const files = parsePromptFiles(prompt);
      content = JSON.stringify((this.behavior.batches ?? ((_req, f) => defaultBatchResponse(f)))(recorded, files));
    } else if (kind === 'synthesis') {
      content = JSON.stringify((this.behavior.synthesis ?? (() => defaultSynthesisResponse()))(recorded, prompt));
    } else {
      content = (this.behavior.query ?? (() => DEFAULT_QUERY_ANSWER))(recorded, prompt);
    }

    this.sendJson(res, 200, {
      id: `chatcmpl-fake-${recorded.index}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: typeof recorded.body?.model === 'string' ? recorded.body.model : 'openllm-fake-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
    });
  }

  private sendJson(res: ServerResponse, status: number, payload: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }
}
