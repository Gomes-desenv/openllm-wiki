import type { PanelTab } from '../types';

const TABS_WITHOUT_WIKI: readonly PanelTab[] = ['settings', 'wikis', 'result'];

export function resolveInitialTab(hasWiki: boolean, requested: PanelTab): PanelTab {
  return hasWiki || TABS_WITHOUT_WIKI.includes(requested) ? requested : 'wiki';
}
