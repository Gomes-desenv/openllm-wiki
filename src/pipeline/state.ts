/**
 * Estado persistido da wiki em `.openllm/state.json`.
 * Guarda origem, domínio, modelo, último resultado, perguntas sugeridas,
 * contradições e temas. Nunca guarda chaves de API.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DomainKind, KbInfo, MergedContradiction, OutputLanguage, ProviderId, RunResult } from '../types';
import { assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { readWikiFile } from '../util/nativeWikiFs';
import { isoDateTime } from '../util/text';

export interface StateTheme {
  title: string;
  slug: string;
  path: string;
}

export interface OpenLlmState {
  version: 1;
  kbPath?: string;
  sourceRoot: string;
  sourceFolderName: string;
  domain: DomainKind;
  createdAt: string;
  updatedAt: string;
  provider: string;
  model: string;
  language?: OutputLanguage;
  lastRun?: RunResult | null;
  suggestedQuestions: string[];
  contradictions: MergedContradiction[];
  themes: StateTheme[];
  keyFindings?: string[];
  risks?: string[];
  openQuestions?: string[];
}

export function stateFilePath(kbPath: string): string {
  return path.join(path.resolve(kbPath), '.openllm', 'state.json');
}

const legacyStateFilePath = (kbPath: string): string => path.join(path.resolve(kbPath), '.axon', 'state.json');

/** Lê o estado; devolve `null` se não existir ou estiver inválido. */
export async function readState(kbPath: string): Promise<OpenLlmState | null> {
  const root = path.resolve(kbPath);
  try {
    await fs.lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  await assertSafeWikiPath(root, stateFilePath(root));
  await assertSafeWikiPath(root, legacyStateFilePath(root));
  try {
    let text: string;
    try {
      text = readWikiFile(root, stateFilePath(kbPath), 'utf8');
    } catch {
      // Existing wikis from earlier versions remain readable; subsequent writes use .openllm/.
      text = readWikiFile(root, legacyStateFilePath(kbPath), 'utf8');
    }
    const data = JSON.parse(text) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return null;
    }
    const record = data as Partial<OpenLlmState>;
    if (typeof record.sourceRoot !== 'string' || !record.sourceRoot) {
      return null;
    }
    return {
      version: 1,
      kbPath: typeof record.kbPath === 'string' ? record.kbPath : path.resolve(kbPath),
      sourceRoot: record.sourceRoot,
      sourceFolderName:
        typeof record.sourceFolderName === 'string' && record.sourceFolderName
          ? record.sourceFolderName
          : path.basename(record.sourceRoot),
      domain: record.domain === 'software' || record.domain === 'documents' ? record.domain : 'general',
      createdAt: typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : isoDateTime(),
      updatedAt: typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : isoDateTime(),
      provider: typeof record.provider === 'string' ? record.provider : '',
      model: typeof record.model === 'string' ? record.model : '',
      language: record.language === 'en' || record.language === 'es' || record.language === 'pt-BR' ? record.language : 'pt-BR',
      lastRun: record.lastRun && typeof record.lastRun === 'object' ? (record.lastRun as RunResult) : null,
      suggestedQuestions: Array.isArray(record.suggestedQuestions)
        ? record.suggestedQuestions.filter((q): q is string => typeof q === 'string')
        : [],
      contradictions: Array.isArray(record.contradictions)
        ? (record.contradictions as MergedContradiction[]).filter(
            (item) => item && typeof item.about === 'string' && typeof item.description === 'string'
          )
        : [],
      themes: Array.isArray(record.themes)
        ? (record.themes as StateTheme[]).filter((item) => item && typeof item.title === 'string' && typeof item.path === 'string')
        : [],
      keyFindings: Array.isArray(record.keyFindings) ? record.keyFindings.filter((v): v is string => typeof v === 'string') : [],
      risks: Array.isArray(record.risks) ? record.risks.filter((v): v is string => typeof v === 'string') : [],
      openQuestions: Array.isArray(record.openQuestions)
        ? record.openQuestions.filter((v): v is string => typeof v === 'string')
        : [],
    };
  } catch {
    return null;
  }
}

/** Grava o estado de forma atômica. */
export async function writeState(kbPath: string, state: OpenLlmState): Promise<void> {
  const fileAbs = stateFilePath(kbPath);
  await fs.mkdir(kbPath, { recursive: true });
  await assertSafeWikiPath(kbPath, fileAbs);
  await writeWikiFile(kbPath, fileAbs, `${JSON.stringify(state, null, 2)}\n`);
  await assertSafeWikiPath(kbPath, fileAbs);
}

/** Verifica se a pasta contém uma wiki válida (`.openllm/state.json`). */
export async function isWikiFolder(kbPath: string): Promise<boolean> {
  const state = await readState(kbPath);
  return state !== null;
}

/** Monta o `KbInfo` a partir do estado e da contagem de páginas. */
export async function kbInfoFromState(kbPath: string, pageCount: number): Promise<KbInfo | null> {
  const state = await readState(kbPath);
  if (!state) {
    return null;
  }
  const kbAbs = path.resolve(kbPath);
  return {
    kbPath: kbAbs,
    name: path.basename(kbAbs),
    sourceRoot: state.sourceRoot,
    sourceFolderName: state.sourceFolderName,
    domain: state.domain,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    pageCount,
  };
}

/** Cria/atualiza campos pontuais do estado (usado por ask/lint). */
export async function patchState(kbPath: string, patch: Partial<OpenLlmState>): Promise<OpenLlmState | null> {
  const existing = await readState(kbPath);
  if (!existing) {
    return null;
  }
  const next: OpenLlmState = {
    ...existing,
    ...patch,
    version: 1,
    updatedAt: patch.updatedAt ?? isoDateTime(),
  };
  await writeState(kbPath, next);
  return next;
}

/** Resumo do provedor atual registrado no estado (para exibição). */
export function providerLabelFromState(state: OpenLlmState | null): { provider: ProviderId | ''; model: string } {
  if (!state) {
    return { provider: '', model: '' };
  }
  const provider = state.provider as ProviderId;
  const valid: ProviderId[] = ['vscode-lm', 'openai', 'anthropic', 'gemini'];
  return { provider: valid.includes(provider) ? provider : '', model: state.model || '' };
}
