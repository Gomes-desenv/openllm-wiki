/**
 * Ponto de entrada da interface do Axon Wiki (webview).
 * O esbuild empacota este arquivo junto com o CSS em media/webview.js e media/webview.css.
 */
import './styles.css';
import { AxonApp } from './app';

function boot(): void {
  try {
    new AxonApp();
  } catch (error) {
    const root = document.getElementById('root');
    if (root) {
      root.innerHTML = '';
      const pre = document.createElement('pre');
      pre.className = 'fatal-error';
      pre.textContent = `Não foi possível iniciar a interface do Axon Wiki.\n${error instanceof Error ? error.message : String(error)}`;
      root.appendChild(pre);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
