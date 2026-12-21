import { createHash, randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { assertSafeWikiPath, MANAGED_WIKI_ARTIFACTS } from '../util/safeWikiPath';

const MANAGED_ARTIFACTS = MANAGED_WIKI_ARTIFACTS;
const TRANSACTION_PREFIX = '.openllm-apply-';
const JOURNAL = 'transaction.json';
const COMMIT = 'committed';
const RECOVERY_LOCK = '.recovery-in-progress';

async function rejectManagedSymlink(source: string): Promise<boolean> {
  if ((await fs.lstat(source)).isSymbolicLink()) {
    throw new Error(`Link simbólico não permitido em artefato gerenciado da wiki: ${source}`);
  }
  return true;
}

export async function prepareReviewWorkspace(kbPath: string): Promise<string> {
  await assertSafeWikiPath(kbPath, kbPath);
  const entries = await fs.readdir(kbPath);
  const stage = await fs.mkdtemp(path.join(kbPath, '.openllm-review-'));
  try {
    for (const entry of entries) {
      if (entry.startsWith('.openllm-review-') || entry.startsWith('.openllm-apply-') || entry.startsWith('.openllm-recovered-') || entry === '.openllm-versions') continue;
      const managed = MANAGED_ARTIFACTS.includes(process.platform === 'win32' ? entry.toLowerCase() : entry);
      await fs.cp(path.join(kbPath, entry), path.join(stage, entry), {
        recursive: true,
        filter: managed ? rejectManagedSymlink : undefined,
      });
    }
    return stage;
  } catch (error) {
    try {
      await fs.rm(stage, { recursive: true, force: true });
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
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink()) {
    hash.update(`link\0${relative}\0${await fs.readlink(absolute)}\0`);
  } else if (stat.isDirectory()) {
    hash.update(`directory\0${relative}\0`);
    for (const entry of (await fs.readdir(absolute)).sort()) {
      await hashPath(hash, root, path.join(relative, entry));
    }
  } else if (stat.isFile()) {
    hash.update(`file\0${relative}\0${stat.size}\0`);
    hash.update(await fs.readFile(absolute));
  } else {
    throw new Error(`O artefato gerenciado não é um arquivo ou pasta: ${absolute}`);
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

async function readTransaction(transaction: string): Promise<TransactionRecord> {
  const journal = path.join(transaction, JOURNAL);
  const stat = await fs.lstat(journal);
  if (!stat.isFile() || stat.size > 100_000) throw new Error('Registro de aplicação inválido.');
  const value: unknown = JSON.parse(await fs.readFile(journal, 'utf8'));
  if (!validTransaction(value)) throw new Error('Registro de aplicação inválido.');
  return value;
}

async function preserveTransaction(kbPath: string, transaction: string): Promise<string> {
  const saved = path.join(kbPath, `.openllm-recovered-${randomBytes(8).toString('hex')}`);
  if (await exists(saved)) throw new Error('O destino para preservar a recuperação já existe.');
  await fs.rename(transaction, saved);
  return saved;
}

async function restoreBackup(backup: string, target: string): Promise<void> {
  const stat = await fs.lstat(backup);
  if (stat.isDirectory()) {
    await fs.mkdir(target);
    for (const name of await fs.readdir(backup)) {
      await fs.cp(path.join(backup, name), path.join(target, name), {
        recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
      });
    }
  } else if (stat.isFile()) {
    await fs.copyFile(backup, target, constants.COPYFILE_EXCL);
  } else if (stat.isSymbolicLink()) {
    await fs.symlink(await fs.readlink(backup), target);
  } else {
    throw new Error(`Cópia de segurança inválida: ${backup}`);
  }
}

/** Reverte uma troca interrompida sem sobrescrever arquivos que mudaram depois dela. */
export async function recoverInterruptedWikiApply(kbPath: string): Promise<string[]> {
  if (!(await exists(kbPath))) return [];
  const notices: string[] = [];
  for (const entry of await fs.readdir(kbPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(TRANSACTION_PREFIX)) continue;
    const transaction = path.join(kbPath, entry.name);
    const recoveryLock = path.join(transaction, RECOVERY_LOCK);
    let locked = false;
    try {
      const record = await readTransaction(transaction);
      if (processStillRunning(record.ownerPid)) {
        throw new Error('A aplicação ainda pode estar em andamento em outro processo.');
      }
      try {
        await fs.mkdir(recoveryLock);
        locked = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error('Outra recuperação está em andamento ou foi interrompida.');
        }
        throw error;
      }
      const commitPath = path.join(transaction, COMMIT);
      if (await exists(commitPath)) {
        if (await fs.readFile(commitPath, 'utf8') !== 'committed\n') throw new Error('Registro de conclusão inválido.');
        if (record.stageName) {
          const stage = path.join(kbPath, record.stageName);
          if (await exists(stage)) {
            if (!(await fs.lstat(stage)).isDirectory()) throw new Error('A pasta da proposta não é válida.');
            const proposal = path.join(stage, '.openllm-proposal.json');
            if (await exists(proposal)) {
              const finished = `${proposal}.finished`;
              if (await exists(finished)) throw new Error('O registro concluído da proposta já existe.');
              await fs.rename(proposal, finished);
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
      await fs.mkdir(displaced, { recursive: true });
      for (const item of record.entries) {
        const target = path.join(kbPath, item.name);
        const backup = path.join(backups, item.name);
        if (!(await exists(backup)) && item.originalHash !== null) continue;
        if (await exists(target)) {
          const saved = path.join(displaced, item.name);
          await fs.rename(target, saved);
          if (await artifactHash(displaced, item.name) !== item.preparedHash) {
            if (!(await exists(target))) await fs.rename(saved, target);
            throw new Error(`O artefato ${item.name} mudou durante a recuperação.`);
          }
        }
        if (item.originalHash !== null) await restoreBackup(backup, target);
      }
      const saved = await preserveTransaction(kbPath, transaction);
      notices.push(`Uma aplicação interrompida foi desfeita. A wiki anterior e a proposta foram preservadas; cópias em ${saved}.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (locked) {
        try {
          await fs.rmdir(recoveryLock);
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
  const rename = options.rename ?? fs.rename;
  const pending = (await fs.readdir(toKbPath)).find((name) => name.startsWith(TRANSACTION_PREFIX));
  if (pending) throw new Error(`Há uma aplicação anterior para revisar em ${path.join(toKbPath, pending)}.`);
  const transaction = path.join(toKbPath, `${TRANSACTION_PREFIX}transaction`);
  try {
    await fs.mkdir(transaction);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`Há uma aplicação anterior para revisar em ${transaction}.`);
    }
    throw error;
  }
  const prepared = path.join(transaction, 'prepared');
  const backups = path.join(transaction, 'backups');
  const entries: ApplyEntry[] = [];
  let preserveBackups = false;
  try {
    await fs.mkdir(prepared);
    await fs.mkdir(backups);
    for (const rel of MANAGED_ARTIFACTS) {
      await fs.cp(path.join(fromKbPath, rel), path.join(prepared, rel), {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: rejectManagedSymlink,
      });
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
    await fs.writeFile(path.join(transaction, `${JOURNAL}.tmp`), JSON.stringify(record), { encoding: 'utf8', flag: 'wx' });
    await fs.rename(path.join(transaction, `${JOURNAL}.tmp`), path.join(transaction, JOURNAL));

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
      await fs.writeFile(path.join(transaction, `${COMMIT}.tmp`), 'committed\n', { encoding: 'utf8', flag: 'wx' });
      await fs.rename(path.join(transaction, `${COMMIT}.tmp`), path.join(transaction, COMMIT));
    } catch (error) {
      const failures: unknown[] = [];
      for (const entry of entries.reverse()) {
        if (entry.installed) {
          try {
            await fs.rm(entry.target, { recursive: true, force: true });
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
        await fs.rm(transaction, { recursive: true, force: true });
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
    await fs.rm(transaction, { recursive: true, force: true });
    return undefined;
  } catch {
    return `Proposta aplicada, mas não foi possível limpar as cópias de segurança em ${transaction}.`;
  }
}
