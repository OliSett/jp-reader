/* Builds the phone app (GitHub Pages) from the extension sources: node web/build.js <site-dir> <github-user> */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const SRC = path.join(__dirname, '..');
const OUT = process.argv[2];
const USER = process.argv[3] || 'OliSett';
if (!OUT) { console.error('usage: node web/build.js <site-dir> <github-user>'); process.exit(1); }
const cp = (from, to = from, fn) => {
  const dst = path.join(OUT, to);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let data = fs.readFileSync(path.join(SRC, from));
  if (fn) data = Buffer.from(fn(data.toString('utf8')));
  fs.writeFileSync(dst, data);
};
cp('background.js');
cp('content/content.js');
for (const f of fs.readdirSync(path.join(SRC, 'lib'))) if (f.endsWith('.js')) cp('lib/' + f, 'lib/' + f, f === 'settings.js' ? t => t.replace('__GH_USER__', USER) : null);
for (const f of fs.readdirSync(path.join(SRC, 'pages'))) {
  cp('pages/' + f, 'pages/' + f, f.endsWith('.html')
    ? t => {
      const vp = '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">';
      t = t.replace(/<meta name="viewport"[^>]*>/, '');
      t = t.replace('<meta charset="utf-8">', '<meta charset="utf-8">' + vp + '\n<script src="../web/frame-shim.js"></script>');
      return t.replace(/<\/head>/, '<link rel="stylesheet" href="../web/frame.css"></head>');
    }
    : null);
}
for (const f of ['frame-shim.js', 'frame.css', 'platform.js', 'settings.html', 'settings.js', 'shell.js']) cp('web/' + f);
cp('web/index.html', 'index.html');
cp('web/manifest.webmanifest', 'manifest.webmanifest');
// offline cache list (data files are cached by the app itself)
const files = [];
const walk = d => { for (const e of fs.readdirSync(path.join(OUT, d), { withFileTypes: true })) { const p = d ? d + '/' + e.name : e.name; if (e.isDirectory()) { if (!/^(data|\.git)$/.test(p)) walk(p); } else if (!/^(sw\.js|README\.md|\.nojekyll)$/.test(p)) files.push(p); } };
walk('');
files.sort();
const hash = crypto.createHash('sha1');
for (const f of files) hash.update(fs.readFileSync(path.join(OUT, f)));
const v = hash.digest('hex').slice(0, 12);
fs.writeFileSync(path.join(OUT, 'sw.js'), `// JP Reader offline cache ${v}
const CACHE = 'jpr-${v}';
const FILES = ${JSON.stringify(['./', ...files])};
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/data/')) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
`);
console.log('built phone app', v, files.length, 'files');
