import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);

// A published package must be loadable from dist, not from TypeScript sources.
// Bundles keep CSS modules, highlight.js and icon markup out of consumer builds
// while React stays a peer dependency.
const entries = {
  index: 'src/index.tsx',
  diff: 'src/diff/index.ts',
  tree: 'src/tree/index.ts',
  virtual: 'src/virtual/index.ts',
  highlight: 'src/highlight.ts',
  markdown: 'src/markdown.ts',
  'file-icon': 'src/components/FileTypeIcon.tsx',
};

await rm('dist', { recursive: true, force: true });

await build({
  entryPoints: entries,
  outdir: 'dist',
  entryNames: '[name]',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react/jsx-runtime', 'highlight.js', 'highlight.js/*', 'material-file-icons'],
  sourcemap: true,
  logLevel: 'info',
});

await build({
  entryPoints: { styles: 'src/styles.css' },
  outdir: 'dist',
  entryNames: '[name]',
  bundle: true,
  loader: { '.css': 'css' },
  logLevel: 'info',
});


await build({
  entryPoints: { ui: 'src/devplatform/ui.css' },
  outdir: 'dist',
  entryNames: '[name]',
  bundle: true,
  loader: { '.css': 'css' },
  logLevel: 'info',
});

await build({
  entryPoints: { devplatform: 'src/devplatform/devplatform.tsx' },
  outdir: 'dist',
  entryNames: '[name]',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  logLevel: 'info',
});

execFileSync('tsc', ['-p', 'tsconfig.build.json'], { stdio: 'inherit' });
console.log('ui: built dist bundles and declarations');
