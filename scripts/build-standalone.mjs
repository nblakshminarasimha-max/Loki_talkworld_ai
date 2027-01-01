// Builds dist/talkworld-meet.html: the whole meeting app in ONE file (no server).
// It works across tabs of the same browser only - perfect for a quick try-out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const safeScript = (code) => code.replace(/<\/script/gi, '<\\/script');

const order = ['util', 'i18n', 'emoji', 'recordlog', 'signaling', 'mesh', 'backend', 'media', 'ui', 'room', 'panels', 'effects', 'looks', 'voice', 'share', 'extras', 'translate', 'assist', 'account', 'main'];
const qr = read('node_modules/qrcode-generator/dist/qrcode.js');
const css = read('public/css/app.css');
const icon = 'data:image/svg+xml;base64,' + Buffer.from(read('public/icons/icon.svg')).toString('base64');

const scripts = [
  `<script>window.TW_STANDALONE = true;</script>`,
  `<script>${safeScript(qr)}</script>`,
  ...order.map((n) => `<script>/* ${n}.js */\n${safeScript(read(`public/js/${n}.js`))}</script>`),
];

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#060a18">
<title>TalkWorld AI 🌍 Meet (demo)</title>
<link rel="icon" href="${icon}">
<style>${css}</style>
</head>
<body>
<div id="app"><div class="big-center"><div><span class="spinner"></span><p class="muted">Loading TalkWorld AI… 🌍</p></div></div></div>
<noscript><div class="big-center"><p>TalkWorld AI needs JavaScript. Please turn it on. 🙏</p></div></noscript>
${scripts.join('\n')}
</body>
</html>
`;

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
const out = path.join(ROOT, 'dist', 'talkworld-meet.html');
fs.writeFileSync(out, html);
console.log(`Wrote ${path.relative(ROOT, out)} (${(html.length / 1024).toFixed(0)} KB)`);
