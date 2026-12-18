import { spawnSync } from 'node:child_process';

const target = `${process.platform}-${process.arch}`;
const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const result = spawnSync(command, [
  'vsce',
  'package',
  '--no-dependencies',
  '--target',
  target,
  '--baseContentUrl',
  'https://github.com/Gomes-desenv/openllm-wiki/blob/HEAD',
  '--baseImagesUrl',
  'https://github.com/Gomes-desenv/openllm-wiki/raw/HEAD',
], {
  shell: process.platform === 'win32',
  stdio: 'inherit',
});

if (result.error) {
  console.error(`[package] ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
