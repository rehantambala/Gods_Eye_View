// Bundles the app into one self-contained HTML fragment that runs on generated demo data
// and uses Claude (through the host page) for natural-language commands.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const res = await build({ entryPoints: ['src/main.js'], bundle: true, minify: !process.env.NOMINIFY, format: 'iife', write: false, target: 'es2020', loader: { '.json': 'json', '.jpg': 'dataurl', '.png': 'dataurl' }, legalComments: 'none' });
const js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
// the propagation worker runs from a blob URL, so its bundle travels inside the page as a string
const wres = await build({ entryPoints: ['src/sat-worker.js'], bundle: true, minify: !process.env.NOMINIFY, format: 'iife', write: false, target: 'es2020', legalComments: 'none' });
const workerSrc = JSON.stringify(wres.outputFiles[0].text).replace(/<\/script/gi, '<\\/script');
let html = readFileSync('index.html', 'utf8');
html = html
  .replace(/<!doctype html>\s*<html[^>]*>\s*<head>\s*<meta charset="utf-8">\s*<meta name="viewport"[^>]*>\s*/i, '')
  .replace(/<\/head>\s*<body>\s*/i, '\n')
  .replace(/\s*<\/body>\s*<\/html>\s*$/i, '\n')
  .replace('<!--CONFIG-->', () => `<script>window.GEV_CONFIG = { mode: 'snapshot', llm: 'claude', media: false, voice: false }; window.GEV_WORKER_SRC = ${workerSrc};</script>`)
  .replace('<script type="module" src="/src/main.js"></script>', () => `<script>${js}</script>`);
html = html.replace(/url\(\/src\/fonts\/([\w.]+)\)/g, (_, f) => `url(data:font/woff2;base64,${readFileSync('src/fonts/' + f).toString('base64')})`);
mkdirSync('dist-artifact', { recursive: true });
writeFileSync('dist-artifact/gods-eye-view.html', html);
console.log('artifact bytes', html.length);
