import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isInside } from './paths';
import { writeWikiFileNative } from './nativeWikiFs';

export const MANAGED_WIKI_ARTIFACTS = ['wiki', 'raw', '.openllm', 'schema.md', 'purpose.md'];

async function assertNoSymlinkTree(filePath: string): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Link simbólico não permitido em artefato gerenciado da wiki: ${filePath}`);
  }
  if (stat.isDirectory()) {
    for (const entry of await fs.readdir(filePath)) {
      await assertNoSymlinkTree(path.join(filePath, entry));
    }
  } else if (!stat.isFile()) {
    throw new Error(`Artefato gerenciado não é arquivo ou diretório regular: ${filePath}`);
  }
}

export async function assertSafeManagedWiki(root: string): Promise<void> {
  try {
    await fs.lstat(path.resolve(root));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const name of MANAGED_WIKI_ARTIFACTS) {
    const target = path.join(root, name);
    await assertSafeWikiPath(root, target);
    await assertNoSymlinkTree(target);
  }
}

/** Verifica os componentes existentes sem seguir links dentro da raiz escolhida. */
export async function assertSafeWikiPath(root: string, destination: string): Promise<void> {
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(destination);
  if (!isInside(rootAbs, targetAbs, path)) {
    throw new Error(`Caminho fora da wiki: ${targetAbs}`);
  }
  const rootStat = await fs.lstat(rootAbs);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`A raiz da wiki precisa ser um diretório real, sem link simbólico: ${rootAbs}`);
  }
  const realRoot = await fs.realpath(rootAbs);
  let current = rootAbs;
  for (const segment of path.relative(rootAbs, targetAbs).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Link simbólico não permitido em caminho gerenciado da wiki: ${current}`);
    }
    const realPath = await fs.realpath(current);
    if (!isInside(realRoot, realPath, path)) {
      throw new Error(`Caminho gerenciado resolve fora da wiki: ${current}`);
    }
  }
}

/** Valida o caminho e a identidade do handle antes de gravar sem seguir links. */
export async function writeWikiFile(
  root: string,
  filePath: string,
  content: string,
  options: { exclusive?: boolean } = {}
): Promise<void> {
  await assertSafeWikiPath(root, filePath);
  writeWikiFileNative(root, filePath, content, options.exclusive ?? false);
}
