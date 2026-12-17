// Build script do OpenLLM Wiki: gera a extensão (Node/CJS) e a interface webview (browser/IIFE).
const esbuild = require('esbuild');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const extensionOptions = {
  entryPoints: ['src/extension.ts'],
  outfile: 'out/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: production ? false : 'inline',
  minify: production,
  logLevel: 'info'
};

const webviewOptions = {
  entryPoints: ['src/webview-src/main.ts'],
  outfile: 'media/webview.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  loader: { '.css': 'css' },
  sourcemap: production ? false : 'inline',
  minify: production,
  logLevel: 'info'
};

async function main() {
  if (watch) {
    const contexts = await Promise.all([esbuild.context(extensionOptions), esbuild.context(webviewOptions)]);
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[esbuild] observando alterações...');
    return;
  }
  await Promise.all([esbuild.build(extensionOptions), esbuild.build(webviewOptions)]);
  console.log('[esbuild] build concluído.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
