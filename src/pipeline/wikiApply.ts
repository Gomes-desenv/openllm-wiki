import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { assertSafeWikiPath, MANAGED_WIKI_ARTIFACTS, writeWikiFile } from '../util/safeWikiPath';
import {
  copyWikiPathNative,
  listWikiDirectory,
  makeWikiDirectory,
  readWikiFile,
  removeWikiPathNative,
  renameWikiPathNative,
  wikiPathKind,
} from '../util/nativeWikiFs';

const MANAGED_ARTIFACTS = MANAGED_WIKI_ARTIFACTS;
const TRANSACTION_PREFIX = '.openllm-apply-';
const JOURNAL = 'transaction.json';
const COMMIT = 'committed';
const RECOVERY_LOCK = '.recovery-in-progress';

export async function prepareReviewWorkspace(kbPath: string): Promise<string> {
  await assertSafeWikiPath(kbPath, kbPath);
  const entries = listWikiDirectory(kbPath, kbPath);
  const stage = path.join(kbPath, `.openllm-review-${randomBytes(12).toString('hex')}`);
  makeWikiDirectory(kbPath, stage, false);
  try {
    for (const entry of entries) {
      if (entry.startsWith('.openllm-review-') || entry.startsWith('.openllm-apply-') || entry.startsWith('.openllm-recovered-')) continue;
      const managed = MANAGED_ARTIFACTS.includes(process.platform === 'win32' ? entry.toLowerCase() : entry);
      if (managed) copyWikiPathNative(kbPath, path.join(kbPath, entry), kbPath, path.join(stage, entry));
      else await fs.cp(path.join(kbPath, entry), path.join(stage, entry), { recursive: true });
    }
    return stage;
  } catch (error) {
    try {
      removeWikiPathNative(kbPath, stage, true);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Falha ao preparar a proposta e limpar ${stage}.`);
    }
    throw error;
  }
}

interface TransactionEntry {
  name: string;
  originalHash: string | null;
  preparedHash: string;
}

interface TransactionRecord {
  version: 1;
  ownerPid: number;
  stageName: string | null;
  entries: TransactionEntry[];
}

interface ApplyEntry {
  target: string;
  backup: string;
  hadOriginal: boolean;
  installed: boolean;
}

interface ApplyOptions {
  rename?: typeof fs.rename;
  beforeSwap?: () => Promise<void>;
  afterCommit?: () => Promise<void>;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function hashPath(hash: ReturnType<typeof createHash>, root: string, relative: string): Promise<void> {
  const absolute = path.join(root, relative);
  if (!(await exists(absolute))) {
    hash.update(`missing\0${relative}\0`);
    return;
  }
  const kind = wikiPathKind(root, absolute);
  if (kind === 'link') {
    throw new Error(`Link simbólico não permitido em artefato gerenciado da wiki: ${absolute}`);
  } else if (kind === 'directory') {
    hash.update(`directory\0${relative}\0`);
    for (const entry of listWikiDirectory(root, absolute)) {
      await hashPath(hash, root, path.join(relative, entry));
    }
  } else {
    const content = readWikiFile(root, absolute);
    hash.update(`file\0${relative}\0${content.length}\0`);
    hash.update(content);
  }
}

async function artifactHash(root: string, name: string): Promise<string> {
  const hash = createHash('sha256');
  await hashPath(hash, root, name);
  return hash.digest('hex');
}

export async function hashManagedWikiArtifacts(kbPath: string): Promise<string> {
  const hash = createHash('sha256');
  for (const artifact of MANAGED_ARTIFACTS) await hashPath(hash, kbPath, artifact);
  return hash.digest('hex');
}

function validTransaction(value: unknown): value is TransactionRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<TransactionRecord>;
  if (record.version !== 1 || !Number.isSafeInteger(record.ownerPid) || (record.ownerPid ?? 0) <= 0 ||
      (record.stageName !== null && (typeof record.stageName !== 'string' || !/^\.openllm-review-[a-zA-Z0-9_-]+$/.test(record.stageName))) ||
      !Array.isArray(record.entries) || record.entries.length !== MANAGED_ARTIFACTS.length) return false;
  return record.entries.every((entry, index) => entry && entry.name === MANAGED_ARTIFACTS[index] &&
    (entry.originalHash === null || (typeof entry.originalHash === 'string' && /^[a-f0-9]{64}$/.test(entry.originalHash))) &&
    typeof entry.preparedHash === 'string' && /^[a-f0-9]{64}$/.test(entry.preparedHash));
}

function processStillRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    throw error;
  }
}

async function readTransaction(kbPath: string, transaction: string): Promise<TransactionRecord> {
  const journal = path.join(transaction, JOURNAL);
  const content = readWikiFile(kbPath, journal);
  if (content.length > 100_000) throw new Error('Registro de aplicação inválido.');
  const value: unknown = JSON.parse(content.toString('utf8'));
  if (!validTransaction(value)) throw new Error('Registro de aplicação inválido.');
  return value;
}

async function preserveTransaction(kbPath: string, transaction: string): Promise<string> {
  const saved = path.join(kbPath, `.openllm-recovered-${randomBytes(8).toString('hex')}`);
  if (await exists(saved)) throw new Error('O destino para preservar a recuperação já existe.');
  renameWikiPathNative(kbPath, transaction, saved);
  return saved;
}

async function restoreBackup(kbPath: string, backup: string, target: string): Promise<void> {
  copyWikiPathNative(kbPath, backup, kbPath, target);
}

/** Reverte uma troca interrompida sem sobrescrever arquivos que mudaram depois dela. */
export async function recoverInterruptedWikiApply(kbPath: string): Promise<string[]> {
  if (!(await exists(kbPath))) return [];
  await assertSafeWikiPath(kbPath, kbPath);
  const notices: string[] = [];
  for (const name of listWikiDirectory(kbPath, kbPath)) {
    if (!name.startsWith(TRANSACTION_PREFIX)) continue;
    const transaction = path.join(kbPath, name);
    if (wikiPathKind(kbPath, transaction) !== 'directory') continue;
    const recoveryLock = path.join(transaction, RECOVERY_LOCK);
    let locked = false;
    try {
      const record = await readTransaction(kbPath, transaction);
      if (processStillRunning(record.ownerPid)) {
        throw new Error('A aplicação ainda pode estar em andamento em outro processo.');
      }
      try {
        makeWikiDirectory(kbPath, recoveryLock, false);
        locked = true;
      } catch (error) {
        if (await exists(recoveryLock)) {
          throw new Error('Outra recuperação está em andamento ou foi interrompida.');
        }
        throw error;
      }
      const commitPath = path.join(transaction, COMMIT);
      if (await exists(commitPath)) {
        if (wikiPathKind(kbPath, commitPath) !== 'file' ||
            readWikiFile(kbPath, commitPath, 'utf8') !== 'committed\n') {
          throw new Error('Registro de conclusão inválido.');
        }
        if (record.stageName) {
          const stage = path.join(kbPath, record.stageName);
          if (await exists(stage)) {
            if (wikiPathKind(kbPath, stage) !== 'directory') throw new Error('A pasta da proposta não é válida.');
            const proposal = path.join(stage, '.openllm-proposal.json');
            if (await exists(proposal)) {
              const finished = `${proposal}.finished`;
              if (await exists(finished)) throw new Error('O registro concluído da proposta já existe.');
              renameWikiPathNative(kbPath, proposal, finished);
            }
            notices.push(`Uma aplicação concluída antes da interrupção foi reconhecida. A cópia da proposta permanece em ${stage}.`);
          }
        }
        let changed = false;
        for (const item of record.entries) {
          if (!(await exists(path.join(kbPath, item.name))) ||
              await artifactHash(kbPath, item.name) !== item.preparedHash) changed = true;
        }
        const saved = await preserveTransaction(kbPath, transaction);
        notices.push(changed
          ? `A wiki mudou após a aplicação. As cópias de segurança foram preservadas em ${saved}.`
          : `As cópias da aplicação interrompida foram preservadas em ${saved}.`);
        continue;
      }

      const backups = path.join(transaction, 'backups');
      const displaced = path.join(transaction, 'displaced');
      for (const item of record.entries) {
        const target = path.join(kbPath, item.name);
        const backup = path.join(backups, item.name);
        const saved = path.join(displaced, item.name);
        const hasTarget = await exists(target);
        const hasBackup = await exists(backup);
        const hasSaved = await exists(saved);
        const targetHash = hasTarget ? await artifactHash(kbPath, item.name) : null;
        if (hasBackup) {
          if (item.originalHash === null || await artifactHash(backups, item.name) !== item.originalHash ||
              (hasTarget && (targetHash !== item.preparedHash || hasSaved))) {
            throw new Error(`O artefato ${item.name} ou sua cópia foi alterado.`);
          }
        } else if (item.originalHash !== null) {
          if (targetHash !== item.originalHash) throw new Error(`A cópia original de ${item.name} não está disponível.`);
        } else if (hasTarget && (targetHash !== item.preparedHash || hasSaved)) {
          throw new Error(`O artefato ${item.name} foi alterado.`);
        }
      }
      makeWikiDirectory(kbPath, displaced, true);
      for (const item of record.entries) {
        const target = path.join(kbPath, item.name);
        const backup = path.join(backups, item.name);
        if (!(await exists(backup)) && item.originalHash !== null) continue;
        if (await exists(target)) {
          const saved = path.join(displaced, item.name);
          renameWikiPathNative(kbPath, target, saved);
          if (await artifactHash(displaced, item.name) !== item.preparedHash) {
            if (!(await exists(target))) renameWikiPathNative(kbPath, saved, target);
            throw new Error(`O artefato ${item.name} mudou durante a recuperação.`);
          }
        }
        if (item.originalHash !== null) await restoreBackup(kbPath, backup, target);
      }
      const saved = await preserveTransaction(kbPath, transaction);
      notices.push(`Uma aplicação interrompida foi desfeita. A wiki anterior e a proposta foram preservadas; cópias em ${saved}.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (locked) {
        try {
          removeWikiPathNative(kbPath, recoveryLock);
        } catch (unlockError) {
          throw new AggregateError([error, unlockError], `Falha na recuperação e ao liberar ${recoveryLock}. Preserve os arquivos para revisão manual.`);
        }
      }
      throw new Error(`Não foi possível recuperar a aplicação em ${transaction}. Os arquivos foram preservados para revisão manual. ${detail}`);
    }
  }
  return notices;
}

export async function applyManagedWikiArtifacts(
  fromKbPath: string,
  toKbPath: string,
  options: ApplyOptions = {}
): Promise<string | undefined> {
  await assertSafeWikiPath(fromKbPath, fromKbPath);
  await assertSafeWikiPath(toKbPath, toKbPath);
  const rename = options.rename ?? ((source: string, destination: string) => {
    renameWikiPathNative(toKbPath, source, destination);
    return Promise.resolve();
  });
  const pending = listWikiDirectory(toKbPath, toKbPath).find((name) => name.startsWith(TRANSACTION_PREFIX));
  if (pending) throw new Error(`Há uma aplicação anterior para revisar em ${path.join(toKbPath, pending)}.`);
  const transaction = path.join(toKbPath, `${TRANSACTION_PREFIX}transaction`);
  try {
    makeWikiDirectory(toKbPath, transaction, false);
  } catch (error) {
    if (await exists(transaction)) {
      throw new Error(`Há uma aplicação anterior para revisar em ${transaction}.`);
    }
    throw error;
  }
  const prepared = path.join(transaction, 'prepared');
  const backups = path.join(transaction, 'backups');
  const entries: ApplyEntry[] = [];
  let preserveBackups = false;
  try {
    makeWikiDirectory(toKbPath, prepared, false);
    makeWikiDirectory(toKbPath, backups, false);
    for (const rel of MANAGED_ARTIFACTS) {
      copyWikiPathNative(fromKbPath, path.join(fromKbPath, rel), toKbPath, path.join(prepared, rel));
    }
    const stage = path.relative(toKbPath, fromKbPath);
    const record: TransactionRecord = {
      version: 1,
      ownerPid: process.pid,
      stageName: /^\.openllm-review-[a-zA-Z0-9_-]+$/.test(stage) ? stage : null,
      entries: [],
    };
    for (const name of MANAGED_ARTIFACTS) {
      record.entries.push({
        name,
        originalHash: await exists(path.join(toKbPath, name)) ? await artifactHash(toKbPath, name) : null,
        preparedHash: await artifactHash(prepared, name),
      });
    }
    await options.beforeSwap?.();
    for (const item of record.entries) {
      const current = await exists(path.join(toKbPath, item.name)) ? await artifactHash(toKbPath, item.name) : null;
      if (current !== item.originalHash) throw new Error('A wiki mudou durante a preparação. A aplicação foi bloqueada.');
    }
    await writeWikiFile(toKbPath, path.join(transaction, `${JOURNAL}.tmp`), JSON.stringify(record), { exclusive: true });
    renameWikiPathNative(toKbPath, path.join(transaction, `${JOURNAL}.tmp`), path.join(transaction, JOURNAL));

    try {
      for (const rel of MANAGED_ARTIFACTS) {
        const entry: ApplyEntry = {
          target: path.join(toKbPath, rel),
          backup: path.join(backups, rel),
          hadOriginal: false,
          installed: false,
        };
        entries.push(entry);
        if (await exists(entry.target)) {
          await rename(entry.target, entry.backup);
          entry.hadOriginal = true;
        }
        await rename(path.join(prepared, rel), entry.target);
        entry.installed = true;
      }
      await writeWikiFile(toKbPath, path.join(transaction, `${COMMIT}.tmp`), 'committed\n', { exclusive: true });
      renameWikiPathNative(toKbPath, path.join(transaction, `${COMMIT}.tmp`), path.join(transaction, COMMIT));
    } catch (error) {
      const failures: unknown[] = [];
      for (const entry of entries.reverse()) {
        if (entry.installed) {
          try {
            removeWikiPathNative(toKbPath, entry.target, true);
          } catch (rollbackError) {
            failures.push(rollbackError);
          }
        }
        if (entry.hadOriginal) {
          try {
            await rename(entry.backup, entry.target);
          } catch (rollbackError) {
            failures.push(rollbackError);
          }
        }
      }
      if (failures.length) {
        preserveBackups = true;
        throw new AggregateError([error, ...failures], `Falha ao aplicar e restaurar a wiki. Cópias de segurança em ${backups}.`);
      }
      throw error;
    }
  } catch (error) {
    if (!preserveBackups) {
      try {
        removeWikiPathNative(toKbPath, transaction, true);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `Falha ao aplicar a wiki e limpar ${transaction}.`);
      }
    }
    throw error;
  }

  try {
    await options.afterCommit?.();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `Proposta aplicada, mas a finalização foi interrompida. Cópias preservadas em ${transaction}. ${detail}`;
  }
  try {
    removeWikiPathNative(toKbPath, transaction, true);
    return undefined;
  } catch {
    return `Proposta aplicada, mas não foi possível limpar as cópias de segurança em ${transaction}.`;
  }
}
