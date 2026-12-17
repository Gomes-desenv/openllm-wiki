/**
 * Renderização de Markdown no leitor da wiki.
 *
 * - HTML embutido desligado (html: false): nada de scripts/estilos vindos das páginas.
 * - [[wikilinks]] viram âncoras com data-wikilink (o app intercepta o clique e abre a página).
 * - Links externos só permitem http/https (e mailto); o app abre via openExternal.
 * - Imagens não são carregadas (viram texto), evitando rastreamento e conteúdo remoto.
 * - Títulos ganham id estável para âncoras [[#Seção]].
 */
import MarkdownIt from 'markdown-it';

export function slugifyHeading(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

interface WikiLinkMeta {
  target: string;
  heading: string;
  alias: string;
  samePage: boolean;
}

function parseWikiLink(inner: string): WikiLinkMeta | null {
  const raw = inner.trim();
  if (!raw || raw.includes('\n') || raw.includes('[') || raw.includes(']')) {
    return null;
  }
  let targetPart = raw;
  let aliasPart = '';
  const pipe = raw.indexOf('|');
  if (pipe >= 0) {
    targetPart = raw.slice(0, pipe).trim();
    aliasPart = raw.slice(pipe + 1).trim();
  }
  let heading = '';
  const hash = targetPart.indexOf('#');
  if (hash >= 0) {
    heading = targetPart.slice(hash + 1).trim();
    targetPart = targetPart.slice(0, hash).trim();
  }
  const samePage = targetPart.length === 0;
  const alias = aliasPart || (samePage ? heading : targetPart) || raw;
  return { target: targetPart, heading, alias, samePage };
}

function createRenderer(): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    typographer: false
  });

  // Só esquemas seguros; links relativos e javascript: viram texto.
  md.validateLink = (url: string): boolean => {
    const trimmed = url.trim().toLowerCase();
    return trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('#');
  };

  // Tabelas ganham um contêiner com rolagem própria para não esticar a página no celular.
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
  md.renderer.rules.table_close = () => '</table></div>';

  // Regra inline para [[wikilinks]].
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const start = state.pos;
    const src = state.src;
    if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5b) {
      return false;
    }
    const end = src.indexOf(']]', start + 2);
    if (end === -1) {
      return false;
    }
    const inner = src.slice(start + 2, end);
    const meta = parseWikiLink(inner);
    if (!meta) {
      return false;
    }
    if (!silent) {
      const token = state.push('wikilink', 'a', 0);
      token.meta = meta;
      token.content = meta.alias;
    }
    state.pos = end + 2;
    return true;
  });

  md.renderer.rules.wikilink = (tokens, idx) => {
    const token = tokens[idx];
    const meta = (token.meta || {}) as WikiLinkMeta;
    const esc = md.utils.escapeHtml;
    const alias = esc(meta.alias);
    const target = esc(meta.target);
    const heading = esc(meta.heading);
    if (meta.samePage && meta.heading) {
      return `<a href="#${heading}" class="wikilink wikilink-local" data-wikilink-heading="${heading}" title="Ir para: ${heading}">${alias}</a>`;
    }
    if (meta.target) {
      const title = meta.heading ? `Abrir página: ${target} › ${heading}` : `Abrir página: ${target}`;
      return `<a href="#" class="wikilink" data-wikilink="${target}"${meta.heading ? ` data-wikilink-heading="${heading}"` : ''} title="${esc(title)}">${alias}</a>`;
    }
    return alias;
  };

  // Imagens não são carregadas: mostramos apenas uma referência em texto.
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    const alt = token.content || token.attrGet('alt') || 'imagem';
    return `<span class="md-image-ref" title="Imagem não carregada no leitor">[imagem: ${md.utils.escapeHtml(alt)}]</span>`;
  };

  // Ids determinísticos nos títulos para âncoras internas.
  md.core.ruler.push('openllm_heading_ids', (state) => {
    const tokens = state.tokens;
    const env = state.env as { headingIds?: Set<string> };
    if (!env.headingIds) {
      env.headingIds = new Set<string>();
    }
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type === 'heading_open') {
        const inline = tokens[i + 1];
        const text = inline && inline.type === 'inline' ? inline.content : '';
        const base = slugifyHeading(text) || 'secao';
        let id = base;
        let n = 2;
        while (env.headingIds.has(id)) {
          id = `${base}-${n}`;
          n += 1;
        }
        env.headingIds.add(id);
        tokens[i].attrSet('id', id);
      }
    }
  });

  return md;
}

const renderer = createRenderer();

/** Renderiza um corpo Markdown em HTML seguro para o leitor. */
export function renderMarkdown(markdown: string, env: Record<string, unknown> = {}): string {
  const source = typeof markdown === 'string' ? markdown : '';
  try {
    return renderer.render(source, env);
  } catch {
    const div = typeof document !== 'undefined' ? document.createElement('div') : null;
    const safe = div ? (div.textContent = source, div.innerHTML) : '';
    return `<pre>${safe}</pre>`;
  }
}

/** Extrai os alvos de [[wikilinks]] de um texto (para citações / testes). */
export function extractWikiLinks(markdown: string): string[] {
  const out: string[] = [];
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const meta = parseWikiLink(m[1]);
    if (meta && meta.target) {
      out.push(meta.target);
    }
  }
  return out;
}

/** Slug de título para âncoras em HTML (reexportado para uso em links de fontes). */
export function headingId(text: string): string {
  return slugifyHeading(text) || 'secao';
}
