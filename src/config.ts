/**
 * Configurações da extensão e segredos.
 *
 * - Provedor/modelos/URLs ficam em configurações de máquina no escopo Global.
 * - Limites e idioma ficam no escopo Workspace (ou Global quando não há workspace).
 * - Chaves de API ficam somente no SecretStorage (`context.secrets`), nunca em
 *   settings.json, estado, logs ou no webview (que só recebe `secretStatus`).
 */

import * as vscode from 'vscode';
import type {
  OutputLanguage,
  ProviderId,
  ProviderModel,
  PublicSettings,
  SaveSettingsRequest,
} from './types';
import {
  createProvider,
  listModels as listProviderModels,
  testConnection as testConnectionRaw,
  type ProviderDeps,
  type ProviderSecrets,
} from './llm';
import { LlmError, friendlyMessage } from './llm/errors';
import { isValidHttpUrl } from './llm/http';
import { modelInfoToKey, type VscodeLmAdapter, type VscodeLmModelInfo } from './llm/vscode-lm';
import { sanitizeFolderName } from './util/paths';

export const CONFIG_SECTION = 'openllm';

export const SECRET_KEYS: Record<'openai' | 'anthropic' | 'gemini', string> = {
  openai: 'openllm.apiKey.openai',
  anthropic: 'openllm.apiKey.anthropic',
  gemini: 'openllm.apiKey.gemini',
};

const LEGACY_CONFIG_SECTION = 'axon';
const LEGACY_SECRET_KEYS: Record<'openai' | 'anthropic' | 'gemini', string> = {
  openai: 'axon.apiKey.openai',
  anthropic: 'axon.apiKey.anthropic',
  gemini: 'axon.apiKey.gemini',
};

export const PROVIDERS: readonly ProviderId[] = ['vscode-lm', 'openai', 'anthropic', 'gemini'];
export const LANGUAGES: readonly OutputLanguage[] = ['pt-BR', 'en', 'es'];

export const SETTING_DEFAULTS = {
  provider: 'vscode-lm' as ProviderId,
  vscodeModel: '',
  'openai.baseUrl': 'https://api.openai.com/v1',
  'openai.model': '',
  'anthropic.baseUrl': 'https://api.anthropic.com',
  'anthropic.model': '',
  'gemini.baseUrl': 'https://generativelanguage.googleapis.com/v1beta',
  'gemini.model': '',
  outputLanguage: 'pt-BR' as OutputLanguage,
  temperature: 0.2,
  maxOutputTokens: 4096,
  maxFiles: 300,
  maxFileBytes: 524_288,
  maxFileChars: 24_000,
  maxTotalChars: 1_200_000,
  batchChars: 48_000,
  excludeGlobs: [] as string[],
  wikiFolderName: 'openllm-wiki',
  outputRoot: '',
} as const;

/** Chaves de escopo "machine" (gravadas em Global). */
const MACHINE_KEYS = [
  'provider',
  'vscodeModel',
  'openai.baseUrl',
  'openai.model',
  'anthropic.baseUrl',
  'anthropic.model',
  'gemini.baseUrl',
  'gemini.model',
  'outputRoot',
] as const;

/** Chaves de escopo "window" (limites/idioma; Workspace se houver, senão Global). */
const WORKSPACE_KEYS = [
  'outputLanguage',
  'temperature',
  'maxOutputTokens',
  'maxFiles',
  'maxFileBytes',
  'maxFileChars',
  'maxTotalChars',
  'batchChars',
  'excludeGlobs',
  'wikiFolderName',
] as const;

/* -------------------------------------------------------------------------- */
/*                                Normalização                                */
/* -------------------------------------------------------------------------- */

function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function isLanguage(value: unknown): value is OutputLanguage {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const rounded = Math.round(num);
  return Math.min(max, Math.max(min, rounded));
}

function clampTemperature(value: unknown): number {
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(num)) {
    return SETTING_DEFAULTS.temperature;
  }
  return Math.min(1, Math.max(0, Math.round(num * 100) / 100));
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const trimmed = entry.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
    if (result.length >= 100) {
      break;
    }
  }
  return result;
}

function cleanString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

/* -------------------------------------------------------------------------- */
/*                                  Segredos                                  */
/* -------------------------------------------------------------------------- */

/** Lê as chaves do SecretStorage (nunca loga nem devolve para o webview). */
export async function readSecrets(secrets: vscode.SecretStorage): Promise<ProviderSecrets> {
  const result: ProviderSecrets = {};
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    try {
      const value = (await secrets.get(SECRET_KEYS[provider])) ?? (await secrets.get(LEGACY_SECRET_KEYS[provider]));
      result[provider] = typeof value === 'string' && value.trim() ? value.trim() : undefined;
    } catch {
      result[provider] = undefined;
    }
  }
  return result;
}

/** Mapa booleano de presença de chave (único dado de segredo exposto ao webview). */
export async function readSecretStatus(secrets: vscode.SecretStorage): Promise<Record<ProviderId, boolean>> {
  const status = await readSecrets(secrets);
  return {
    'vscode-lm': true,
    openai: Boolean(status.openai),
    anthropic: Boolean(status.anthropic),
    gemini: Boolean(status.gemini),
  };
}

/* -------------------------------------------------------------------------- */
/*                              Leitura efetiva                               */
/* -------------------------------------------------------------------------- */

/** Lê as configurações efetivas (merged Global/Workspace) e o status dos segredos. */
export async function getPublicSettings(secrets: vscode.SecretStorage): Promise<PublicSettings> {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const legacy = vscode.workspace.getConfiguration(LEGACY_CONFIG_SECTION);
  const read = <T>(key: string, fallback: T): T => {
    const value = config.get<unknown>(key, fallback);
    const oldValue = legacy.get<unknown>(key, undefined);
    const inspected = config.inspect<unknown>(key);
    const explicitlySet = inspected?.globalValue !== undefined || inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined;
    return (!explicitlySet && oldValue !== undefined && Object.is(value, fallback)) ? oldValue as T : value as T;
  };
  const providerRaw = read('provider', SETTING_DEFAULTS.provider);
  const languageRaw = read('outputLanguage', SETTING_DEFAULTS.outputLanguage);
  const folderRaw = read('wikiFolderName', SETTING_DEFAULTS.wikiFolderName);
  const settings: PublicSettings = {
    provider: isProviderId(providerRaw) ? providerRaw : SETTING_DEFAULTS.provider,
    vscodeModel: cleanString(read('vscodeModel', SETTING_DEFAULTS.vscodeModel)),
    openai: {
      baseUrl: cleanString(read('openai.baseUrl', SETTING_DEFAULTS['openai.baseUrl'])) || SETTING_DEFAULTS['openai.baseUrl'],
      model: cleanString(read('openai.model', SETTING_DEFAULTS['openai.model'])),
    },
    anthropic: {
      baseUrl: cleanString(read('anthropic.baseUrl', SETTING_DEFAULTS['anthropic.baseUrl'])) || SETTING_DEFAULTS['anthropic.baseUrl'],
      model: cleanString(read('anthropic.model', SETTING_DEFAULTS['anthropic.model'])),
    },
    gemini: {
      baseUrl: cleanString(read('gemini.baseUrl', SETTING_DEFAULTS['gemini.baseUrl'])) || SETTING_DEFAULTS['gemini.baseUrl'],
      model: cleanString(read('gemini.model', SETTING_DEFAULTS['gemini.model'])),
    },
    outputLanguage: isLanguage(languageRaw) ? languageRaw : SETTING_DEFAULTS.outputLanguage,
    temperature: clampTemperature(read('temperature', SETTING_DEFAULTS.temperature)),
    maxOutputTokens: clampNumber(read('maxOutputTokens', SETTING_DEFAULTS.maxOutputTokens), SETTING_DEFAULTS.maxOutputTokens, 256, 64_000),
    maxFiles: clampNumber(read('maxFiles', SETTING_DEFAULTS.maxFiles), SETTING_DEFAULTS.maxFiles, 1, 2000),
    maxFileBytes: clampNumber(read('maxFileBytes', SETTING_DEFAULTS.maxFileBytes), SETTING_DEFAULTS.maxFileBytes, 4096, 64 * 1024 * 1024),
    maxFileChars: clampNumber(read('maxFileChars', SETTING_DEFAULTS.maxFileChars), SETTING_DEFAULTS.maxFileChars, 1000, 500_000),
    maxTotalChars: clampNumber(read('maxTotalChars', SETTING_DEFAULTS.maxTotalChars), SETTING_DEFAULTS.maxTotalChars, 10_000, 50_000_000),
    batchChars: clampNumber(read('batchChars', SETTING_DEFAULTS.batchChars), SETTING_DEFAULTS.batchChars, 4000, 500_000),
    excludeGlobs: cleanStringList(read('excludeGlobs', SETTING_DEFAULTS.excludeGlobs)),
    wikiFolderName: sanitizeFolderName(cleanString(folderRaw, SETTING_DEFAULTS.wikiFolderName), SETTING_DEFAULTS.wikiFolderName),
    outputRoot: cleanString(read('outputRoot', SETTING_DEFAULTS.outputRoot)),
    secretStatus: await readSecretStatus(secrets),
  };
  return settings;
}

/* -------------------------------------------------------------------------- */
/*                              Salvar ajustes                                */
/* -------------------------------------------------------------------------- */

async function updateOrThrow(config: vscode.WorkspaceConfiguration, key: string, value: unknown, target: vscode.ConfigurationTarget): Promise<void> {
  try {
    await config.update(key, value, target);
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    throw new Error(
      `Não foi possível salvar a configuração "openllm.${key}". ${detail ? 'Confira se o arquivo de configurações do workspace permite escrita.' : 'Tente novamente.'}`.trim()
    );
  }
}

/**
 * Aplica um `SaveSettingsRequest` parcial:
 * - provedor/modelos/URLs → Global (machine);
 * - idioma/limites → Workspace quando há workspace, senão Global;
 * - chaves → SecretStorage (`store`) e `clearKeys` → `delete`.
 * Devolve as configurações públicas atualizadas (com `secretStatus`).
 */
export async function saveSettings(request: SaveSettingsRequest, secrets: vscode.SecretStorage): Promise<PublicSettings> {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const global = vscode.ConfigurationTarget.Global;
  const windowTarget = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  const req = request && typeof request === 'object' ? request : {};

  // ------------------------------ validação ------------------------------
  const updates: { key: string; value: unknown; target: vscode.ConfigurationTarget }[] = [];

  if (req.provider !== undefined) {
    if (!isProviderId(req.provider)) {
      throw new Error('Provedor de IA inválido. Escolha entre VS Code, OpenAI-compatível, Anthropic ou Gemini.');
    }
    updates.push({ key: 'provider', value: req.provider, target: global });
  }
  if (req.vscodeModel !== undefined) {
    updates.push({ key: 'vscodeModel', value: cleanString(req.vscodeModel), target: global });
  }
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    const nested = req[provider];
    if (nested && typeof nested === 'object') {
      if (nested.baseUrl !== undefined) {
        const value = cleanString(nested.baseUrl);
        if (!value || !isValidHttpUrl(value)) {
          throw new Error(
            `A URL base de ${provider === 'openai' ? 'OpenAI-compatível' : provider === 'anthropic' ? 'Anthropic' : 'Google Gemini'} é inválida. Use um endereço começando com http:// ou https://.`
          );
        }
        updates.push({ key: `${provider}.baseUrl`, value, target: global });
      }
      if (nested.model !== undefined) {
        updates.push({ key: `${provider}.model`, value: cleanString(nested.model), target: global });
      }
    }
  }
  if (req.outputLanguage !== undefined) {
    if (!isLanguage(req.outputLanguage)) {
      throw new Error('Idioma de saída inválido. Escolha entre Português do Brasil, English ou Español.');
    }
    updates.push({ key: 'outputLanguage', value: req.outputLanguage, target: windowTarget });
  }
  if (req.temperature !== undefined) {
    updates.push({ key: 'temperature', value: clampTemperature(req.temperature), target: windowTarget });
  }
  if (req.maxOutputTokens !== undefined) {
    updates.push({ key: 'maxOutputTokens', value: clampNumber(req.maxOutputTokens, SETTING_DEFAULTS.maxOutputTokens, 256, 64_000), target: windowTarget });
  }
  if (req.maxFiles !== undefined) {
    updates.push({ key: 'maxFiles', value: clampNumber(req.maxFiles, SETTING_DEFAULTS.maxFiles, 1, 2000), target: windowTarget });
  }
  if (req.maxFileBytes !== undefined) {
    updates.push({ key: 'maxFileBytes', value: clampNumber(req.maxFileBytes, SETTING_DEFAULTS.maxFileBytes, 4096, 64 * 1024 * 1024), target: windowTarget });
  }
  if (req.maxFileChars !== undefined) {
    updates.push({ key: 'maxFileChars', value: clampNumber(req.maxFileChars, SETTING_DEFAULTS.maxFileChars, 1000, 500_000), target: windowTarget });
  }
  if (req.maxTotalChars !== undefined) {
    updates.push({ key: 'maxTotalChars', value: clampNumber(req.maxTotalChars, SETTING_DEFAULTS.maxTotalChars, 10_000, 50_000_000), target: windowTarget });
  }
  if (req.batchChars !== undefined) {
    updates.push({ key: 'batchChars', value: clampNumber(req.batchChars, SETTING_DEFAULTS.batchChars, 4000, 500_000), target: windowTarget });
  }
  if (req.excludeGlobs !== undefined) {
    updates.push({ key: 'excludeGlobs', value: cleanStringList(req.excludeGlobs), target: windowTarget });
  }
  if (req.wikiFolderName !== undefined) {
    updates.push({ key: 'wikiFolderName', value: sanitizeFolderName(cleanString(req.wikiFolderName), SETTING_DEFAULTS.wikiFolderName), target: windowTarget });
  }
  if (req.outputRoot !== undefined) {
    updates.push({ key: 'outputRoot', value: cleanString(req.outputRoot), target: global });
  }

  // ------------------------------ persistência ------------------------------
  for (const update of updates) {
    await updateOrThrow(config, update.key, update.value, update.target);
  }

  // Chaves: limpar antes de gravar as novas (se ambas vierem, a nova vence).
  if (Array.isArray(req.clearKeys)) {
    for (const provider of req.clearKeys) {
      if (provider === 'openai' || provider === 'anthropic' || provider === 'gemini') {
        try {
          await secrets.delete(SECRET_KEYS[provider]);
          await secrets.delete(LEGACY_SECRET_KEYS[provider]);
        } catch {
          throw new Error('Não foi possível remover a chave de API do cofre seguro do VS Code. Tente novamente.');
        }
      }
    }
  }
  if (req.apiKeys && typeof req.apiKeys === 'object') {
    for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
      const value = req.apiKeys[provider];
      if (typeof value !== 'string') {
        continue;
      }
      const key = value.trim();
      if (!key) {
        continue;
      }
      // Nunca aceita chaves com quebras de linha/caracteres de controle.
      if (/[\r\n\u0000-\u001f\u007f]/.test(key)) {
        throw new Error('A chave de API contém caracteres inválidos. Copie e cole a chave novamente.');
      }
      try {
        await secrets.store(SECRET_KEYS[provider], key);
      } catch {
        throw new Error('Não foi possível salvar a chave de API no cofre seguro do VS Code. Tente novamente.');
      }
    }
  }

  return getPublicSettings(secrets);
}

/** Indica se o provedor escolhido tem configuração mínima para uso (para o status da UI). */
export function isProviderReady(settings: PublicSettings): boolean {
  switch (settings.provider) {
    case 'openai':
      return Boolean(settings.openai.model.trim()) && (settings.secretStatus.openai || /^http:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(settings.openai.baseUrl));
    case 'anthropic':
      return Boolean(settings.anthropic.model.trim()) && settings.secretStatus.anthropic;
    case 'gemini':
      return Boolean(settings.gemini.model.trim()) && settings.secretStatus.gemini;
    case 'vscode-lm':
    default:
      return true;
  }
}

/* -------------------------------------------------------------------------- */
/*                       Adapter do `vscode.lm` (injetado)                    */
/* -------------------------------------------------------------------------- */

/**
 * Adapter real do `vscode.lm` para o provedor `vscode-lm`. O módulo `llm/` é
 * puro; só aqui tocamos a API do VS Code.
 */
export function createVscodeLmAdapter(): VscodeLmAdapter {
  const list = async (): Promise<VscodeLmModelInfo[]> => {
    const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
    if (!lm || typeof lm.selectChatModels !== 'function') {
      return [];
    }
    const models = await lm.selectChatModels({});
    const infos: VscodeLmModelInfo[] = [];
    for (const model of models ?? []) {
      const vendor = String(model.vendor ?? '');
      const id = String(model.id ?? '');
      if (!id) {
        continue;
      }
      const info: VscodeLmModelInfo = {
        key: modelInfoToKey(vendor, id),
        id,
        vendor,
        name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : modelInfoToKey(vendor, id),
        family: typeof model.family === 'string' && model.family ? model.family : undefined,
        maxInputTokens: typeof model.maxInputTokens === 'number' ? model.maxInputTokens : undefined,
      };
      if (!infos.some((existing) => existing.key === info.key)) {
        infos.push(info);
      }
    }
    return infos.sort((a, b) => a.key.localeCompare(b.key));
  };

  return {
    listModels: list,
    async send(params): Promise<{ text: string; model: string }> {
      const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
      if (!lm || typeof lm.selectChatModels !== 'function') {
        throw new LlmError(
          'no-model',
          'A API de modelos do VS Code não está disponível nesta janela. Escolha outro provedor em Ajustes.',
          { provider: 'vscode-lm' }
        );
      }
      if (params.signal?.aborted) {
        throw new LlmError('cancelled', friendlyMessage('cancelled', 'vscode-lm'), { provider: 'vscode-lm' });
      }
      const models = await lm.selectChatModels({});
      const chosen = (models ?? []).find((model) => modelInfoToKey(String(model.vendor ?? ''), String(model.id ?? '')) === params.modelKey);
      if (!chosen) {
        throw new LlmError(
          'config',
          'O modelo escolhido do VS Code não está mais disponível. Abra Ajustes, atualize a lista de modelos e escolha outro.',
          { provider: 'vscode-lm' }
        );
      }
      const cts = new vscode.CancellationTokenSource();
      const onAbort = (): void => cts.cancel();
      if (params.signal) {
        if (params.signal.aborted) {
          cts.cancel();
        } else {
          params.signal.addEventListener('abort', onAbort, { once: true });
        }
      }
      let text = '';
      try {
        const messages = [vscode.LanguageModelChatMessage.User(`${params.system}\n\n${params.user}`)];
        const response = await chosen.sendRequest(messages, {}, cts.token);
        for await (const chunk of response.text) {
          if (params.signal?.aborted) {
            cts.cancel();
            throw new LlmError('cancelled', friendlyMessage('cancelled', 'vscode-lm'), { provider: 'vscode-lm' });
          }
          text += chunk;
          params.onToken?.(chunk);
        }
        return { text, model: params.modelKey };
      } catch (error) {
        if (error instanceof LlmError) {
          throw error;
        }
        if (error instanceof vscode.LanguageModelError) {
          const code = error.code ?? '';
          if (code === vscode.LanguageModelError.Blocked.name) {
            throw new LlmError('rate-limit', friendlyMessage('rate-limit', 'vscode-lm'), { provider: 'vscode-lm', cause: error });
          }
          if (code === vscode.LanguageModelError.NoPermissions.name) {
            throw new LlmError('auth', friendlyMessage('auth', 'vscode-lm'), { provider: 'vscode-lm', cause: error });
          }
          if (code === vscode.LanguageModelError.NotFound.name) {
            throw new LlmError('config', friendlyMessage('config', 'vscode-lm'), { provider: 'vscode-lm', cause: error });
          }
          throw new LlmError('unknown', friendlyMessage('unknown', 'vscode-lm'), { provider: 'vscode-lm', cause: error });
        }
        throw error;
      } finally {
        if (params.signal) {
          params.signal.removeEventListener('abort', onAbort);
        }
        cts.dispose();
      }
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                     Fachadas de provedor usadas pelo painel                */
/* -------------------------------------------------------------------------- */

/** Dependências injetadas nos provedores (adapter do VS Code, fetch, timeout). */
export function providerDeps(adapter?: VscodeLmAdapter): ProviderDeps {
  return {
    vscodeLm: adapter ?? createVscodeLmAdapter(),
  };
}

/** Cria o provedor configurado usando as configurações atuais + segredos. */
export async function buildProvider(
  settings: PublicSettings,
  secrets: vscode.SecretStorage,
  override?: { provider?: ProviderId; secret?: string },
  deps?: ProviderDeps
) {
  const secretMap = await readSecrets(secrets);
  return createProvider({
    settings,
    provider: override?.provider,
    secret: override?.secret,
    secrets: secretMap,
    deps: deps ?? providerDeps(),
  });
}

/** Lista modelos de um provedor para a UI de Ajustes. */
export async function listModelsFor(
  provider: ProviderId,
  secrets: vscode.SecretStorage,
  deps?: ProviderDeps
): Promise<ProviderModel[]> {
  const settings = await getPublicSettings(secrets);
  const secretMap = await readSecrets(secrets);
  return listProviderModels({
    provider,
    settings,
    secrets: secretMap,
    deps: deps ?? providerDeps(),
  });
}

/** Testa a conexão de um provedor para a UI de Ajustes. */
export async function testProviderConnection(
  provider: ProviderId,
  secrets: vscode.SecretStorage,
  deps?: ProviderDeps
): Promise<{ ok: boolean; message: string; model?: string }> {
  const settings = await getPublicSettings(secrets);
  const secretMap = await readSecrets(secrets);
  return testConnectionRaw({
    provider,
    settings,
    secrets: secretMap,
    deps: deps ?? providerDeps(),
  });
}

/** Exportado para diagnóstico: nomes das chaves de configuração de máquina. */
export const MACHINE_SCOPE_KEYS = MACHINE_KEYS;
/** Exportado para diagnóstico: nomes das chaves de configuração de janela/workspace. */
export const WORKSPACE_SCOPE_KEYS = WORKSPACE_KEYS;
