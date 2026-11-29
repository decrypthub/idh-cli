// Package the real UI resource and preserve cli.py's per-request endpoint binding.
import { readFile, writeFile, rename } from 'node:fs/promises';
const input = new URL('./dist/index.html', import.meta.url);
const output = new URL('../src/idh/panel.html', import.meta.url);
const temporary = new URL('../src/idh/panel.html.tmp', import.meta.url);
const marker = '<!-- IDH_DEVICE_ENDPOINT -->';
let html = (await readFile(input, 'utf8')).replace(/\r\r?\n/g, '\n');
if (!html.includes('<head>')) throw new Error('Built panel has no head');
if (!html.includes(marker)) html = html.replace('<head>', '<head>\n' + marker);
if (html.split(marker).length !== 2) throw new Error('Endpoint marker must be unique');
await writeFile(temporary, html, 'utf8');
await rename(temporary, output);
if (await readFile(output, 'utf8') !== html) throw new Error('Packaged panel readback differs');
console.log('Packaged panel.html: unique endpoint marker, LF, verified readback');
