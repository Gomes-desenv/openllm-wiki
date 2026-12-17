/**
 * Ponte entre o webview e a extensão do VS Code.
 *
 * No VS Code, `acquireVsCodeApi()` é injetado pelo host do webview e só pode ser
 * chamado uma vez por carregamento. Fora dele (harness de pré-visualização/testes),
 * usamos um stub inofensivo para que a interface continue funcionando.
 */
import type { ExtToWebview, WebviewToExt } from '../types';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
    __openllmPreviewMessages?: WebviewToExt[];
  }
}

let cachedApi: VsCodeApi | null = null;

function createFallbackApi(): VsCodeApi {
  let state: unknown = undefined;
  return {
    postMessage(message: unknown): void {
      if (typeof window !== 'undefined') {
        if (!Array.isArray(window.__openllmPreviewMessages)) {
          window.__openllmPreviewMessages = [];
        }
        window.__openllmPreviewMessages.push(message as WebviewToExt);
        try {
          window.dispatchEvent(new CustomEvent('openllm:post-message', { detail: message }));
        } catch {
          // Apenas conveniência para o harness de pré-visualização.
        }
      } else {
        console.log('[OpenLLM preview] postMessage:', message);
      }
    },
    getState(): unknown {
      return state;
    },
    setState(next: unknown): void {
      state = next;
    }
  };
}

export function getVsCodeApi(): VsCodeApi {
  if (cachedApi) {
    return cachedApi;
  }
  if (typeof acquireVsCodeApi === 'function') {
    cachedApi = acquireVsCodeApi();
  } else if (typeof window !== 'undefined' && typeof window.acquireVsCodeApi === 'function') {
    cachedApi = window.acquireVsCodeApi();
  } else {
    cachedApi = createFallbackApi();
  }
  return cachedApi;
}

/** Envia uma mensagem tipada para a extensão. */
export function postToExtension(message: WebviewToExt): void {
  getVsCodeApi().postMessage(message);
}

/** Escuta mensagens vindas da extensão (e do harness de pré-visualização). */
export function onExtensionMessage(handler: (message: ExtToWebview) => void): void {
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as ExtToWebview | undefined;
    if (!data || typeof data !== 'object' || typeof (data as { type?: unknown }).type !== 'string') {
      return;
    }
    handler(data);
  });
}
