/**
 * Ícones inline (SVG) da interface do OpenLLM Wiki.
 * Nenhum recurso externo: tudo é desenhado com traço em currentColor.
 */

export type IconName =
  | 'sparkle'
  | 'graph'
  | 'book'
  | 'settings'
  | 'refresh'
  | 'search'
  | 'chevron'
  | 'close'
  | 'plus'
  | 'minus'
  | 'fit'
  | 'chat'
  | 'checklist'
  | 'play'
  | 'edit'
  | 'check'
  | 'alert'
  | 'folder'
  | 'shield'
  | 'link'
  | 'send'
  | 'arrow-left'
  | 'list'
  | 'reset'
  | 'key'
  | 'sliders'
  | 'file'
  | 'eye'
  | 'external'
  | 'spinner'
  | 'info'
  | 'trash'
  | 'stop';

const PATHS: Record<IconName, string> = {
  sparkle: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/>',
  graph: '<circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="8" r="2.4"/><circle cx="11" cy="18" r="2.4"/><path d="M8.2 6.6l7.4 1.1M7.2 8.1l2.9 7.7M16.7 10.1l-4.2 6"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H20v16H6.5A2.5 2.5 0 004 21.5v-16z"/><path d="M4 19a2.5 2.5 0 012.5-2.5H20M8 7h8M8 11h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.9.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.9l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.9.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-3.8-3.8"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  chat: '<path d="M21 12a8 8 0 01-8 8H4l2.3-3.4A8 8 0 1121 12z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/>',
  checklist: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M3.5 6l1.2 1.2L7 4.8M3.5 12l1.2 1.2L7 10.8M3.5 18l1.2 1.2L7 16.8"/>',
  play: '<path d="M7 4.5v15l12-7.5-12-7.5z"/>',
  edit: '<path d="M4 20h4l11-11a2.8 2.8 0 00-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  alert: '<path d="M12 3.5L2.8 19.5h18.4L12 3.5z"/><path d="M12 10v4.5M12 17.3h.01"/>',
  folder: '<path d="M3 6.5A2.5 2.5 0 015.5 4h4l2 2.5h7A2.5 2.5 0 0121 9v8.5a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 17.5v-11z"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6L12 3z"/><path d="M8.8 12l2.2 2.2 4.2-4.4"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1.2-1.2"/>',
  send: '<path d="M21 3L10.5 13.5M21 3l-6.5 18-4-8.5L2 8.5 21 3z"/>',
  'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
  reset: '<path d="M4 4v6h6"/><path d="M4.5 10a8 8 0 111.8 8.3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M13.5 9.5l2 2"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  file: '<path d="M6 3h8l5 5v13H6V3z"/><path d="M14 3v5h5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13.5V20H4V6h6.5"/>',
  spinner: '<path d="M12 3a9 9 0 109 9" />',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/><path d="M10 11v5M14 11v5"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>'
};

export function icon(name: IconName, size = 16, className = ''): string {
  const cls = className ? `icon ${className}` : 'icon';
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}

/** Marca gráfica do OpenLLM: nós conectados em uma rede. */
export function openllmMark(size = 28, className = ''): string {
  const cls = className ? `openllm-mark ${className}` : 'openllm-mark';
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="openllm-grad-${size}" x1="6" y1="42" x2="42" y2="6" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#22D3EE"/>
        <stop offset="0.55" stop-color="#8B5CF6"/>
        <stop offset="1" stop-color="#F472B6"/>
      </linearGradient>
    </defs>
    <rect x="1.5" y="1.5" width="45" height="45" rx="13" fill="#0E1120" stroke="#242A45"/>
    <path d="M13 35L24 12.5L35 35" stroke="url(#openllm-grad-${size})" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M18 27h12" stroke="url(#openllm-grad-${size})" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
    <circle cx="13" cy="35" r="3.4" fill="#22D3EE"/>
    <circle cx="35" cy="35" r="3.4" fill="#F472B6"/>
    <circle cx="24" cy="12.5" r="3.8" fill="#8B5CF6"/>
    <circle cx="24" cy="27" r="2.3" fill="#E8EAF6"/>
  </svg>`;
}
