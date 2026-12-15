import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('public/images', {recursive: true});
await copyFile('docs/new logo.png', 'public/images/new-logo.png');

await build({
  entryPoints: ['src/client/main.jsx'],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  jsx: 'automatic',
  outfile: 'public/assets/app.js',
  minify: process.env.NODE_ENV === 'production',
  sourcemap: true,
  logLevel: 'info',
});
