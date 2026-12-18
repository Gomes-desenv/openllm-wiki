import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { isInside } from './paths';

interface NativeWikiFs {
  readFile(root: string, relativePath: string): Buffer;
  rename(root: string, fromRelativePath: string, toRelativePath: string, replace: boolean): void;
  writeFile(root: string, relativePath: string, temporaryName: string, content: Buffer, exclusive: boolean): void;
  writeFileWithHook(
    root: string,
    relativePath: string,
    temporaryName: string,
    content: Buffer,
    exclusive: boolean,
    hook: () => void
  ): void;
  makeDirectory(root: string, relativePath: string, recursive: boolean): void;
  kind(root: string, relativePath: string): 'file' | 'directory' | 'link';
  listDirectory(root: string, relativePath: string): string[];
  remove(root: string, relativePath: string): void;
}

function repositoryRoot(): string {
  const configured = process.env.OPENLLM_REPO_ROOT;
  if (configured) return path.resolve(configured);
  return path.resolve(__dirname, '..');
}

const root = repositoryRoot();
const requireFromRoot = createRequire(path.join(root, 'package.json'));
const native = requireFromRoot(path.join(root, 'build', 'Release', 'safe_wiki_fs.node')) as NativeWikiFs;

function relativePath(rootPath: string, targetPath: string): { root: string; relative: string } {
  const rootAbs = path.resolve(rootPath);
  const targetAbs = path.resolve(targetPath);
  if (!isInside(rootAbs, targetAbs, path) || rootAbs === targetAbs) {
    throw new Error(`Caminho fora da wiki ou aponta para a raiz: ${targetAbs}`);
  }
  return { root: rootAbs, relative: path.relative(rootAbs, targetAbs) };
}

function relativeDirectory(rootPath: string, targetPath: string): { root: string; relative: string } {
  const rootAbs = path.resolve(rootPath);
  const targetAbs = path.resolve(targetPath);
  if (!isInside(rootAbs, targetAbs, path)) {
    throw new Error(`Caminho fora da wiki: ${targetAbs}`);
  }
  return { root: rootAbs, relative: path.relative(rootAbs, targetAbs) };
}

export function readWikiFile(rootPath: string, targetPath: string): Buffer;
export function readWikiFile(rootPath: string, targetPath: string, encoding: BufferEncoding): string;
export function readWikiFile(
  rootPath: string,
  targetPath: string,
  encoding?: BufferEncoding
): Buffer | string {
  const target = relativePath(rootPath, targetPath);
  const content = native.readFile(target.root, target.relative);
  return encoding ? content.toString(encoding) : content;
}

export function writeWikiFileNative(
  rootPath: string,
  targetPath: string,
  content: string,
  exclusive: boolean
): void {
  const target = relativePath(rootPath, targetPath);
  writeWikiBufferNative(target.root, target.relative, Buffer.from(content, 'utf8'), exclusive);
}

function writeWikiBufferNative(
  rootPath: string,
  relativeTarget: string,
  content: Buffer,
  exclusive: boolean
): void {
  const target = relativePath(rootPath, path.resolve(rootPath, relativeTarget));
  native.writeFile(
    target.root,
    target.relative,
    `.openllm-write-${randomBytes(16).toString('hex')}.tmp`,
    content,
    exclusive
  );
}

export function writeWikiFileNativeWithHook(
  rootPath: string,
  targetPath: string,
  content: string,
  exclusive: boolean,
  hook: () => void
): void {
  const target = relativePath(rootPath, targetPath);
  native.writeFileWithHook(
    target.root,
    target.relative,
    `.openllm-write-${randomBytes(16).toString('hex')}.tmp`,
    Buffer.from(content, 'utf8'),
    exclusive,
    hook
  );
}

export function makeWikiDirectory(rootPath: string, targetPath: string, recursive = true): void {
  const target = relativePath(rootPath, targetPath);
  native.makeDirectory(target.root, target.relative, recursive);
}

export function wikiPathKind(rootPath: string, targetPath: string): 'file' | 'directory' | 'link' {
  const target = relativePath(rootPath, targetPath);
  return native.kind(target.root, target.relative);
}

export function listWikiDirectory(rootPath: string, targetPath: string): string[] {
  const target = relativeDirectory(rootPath, targetPath);
  return native.listDirectory(target.root, target.relative);
}

export function removeWikiPathNative(rootPath: string, targetPath: string, recursive = false): void {
  const target = relativePath(rootPath, targetPath);
  if (recursive && native.kind(target.root, target.relative) === 'directory') {
    for (const name of native.listDirectory(target.root, target.relative)) {
      removeWikiPathNative(target.root, path.join(targetPath, name), true);
    }
  }
  native.remove(target.root, target.relative);
}

export function copyWikiPathNative(
  sourceRootPath: string,
  sourcePath: string,
  destinationRootPath: string,
  destinationPath: string
): void {
  const source = relativePath(sourceRootPath, sourcePath);
  const destination = relativePath(destinationRootPath, destinationPath);
  const kind = native.kind(source.root, source.relative);
  if (kind === 'link') throw new Error(`Link simbólico não permitido em artefato gerenciado da wiki: ${sourcePath}`);
  if (kind === 'file') {
    const content = native.readFile(source.root, source.relative);
    writeWikiBufferNative(destination.root, destination.relative, content, true);
    return;
  }
  makeWikiDirectory(destination.root, destinationPath, false);
  for (const name of native.listDirectory(source.root, source.relative)) {
    copyWikiPathNative(
      source.root,
      path.join(sourcePath, name),
      destination.root,
      path.join(destinationPath, name)
    );
  }
}

export function renameWikiPathNative(
  rootPath: string,
  fromPath: string,
  toPath: string,
  replace = false
): void {
  const from = relativePath(rootPath, fromPath);
  const to = relativePath(rootPath, toPath);
  if (from.root !== to.root) throw new Error('Rename seguro exige a mesma raiz da wiki.');
  native.rename(from.root, from.relative, to.relative, replace);
}
