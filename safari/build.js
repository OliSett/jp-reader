#!/usr/bin/env node
/* Builds the iOS/macOS Safari Web Extension folder from the shared source.
 *   node safari/build.js <outDir> <dataDir>
 * outDir/extension  → the Web Extension (fed to xcrun safari-web-extension-packager by build-ios.command)
 * Safari reads extension .js with the wrong text encoding, so every non-ASCII character is written as \uXXXX. */
const fs = require('fs'), path = require('path');
const SRC = path.resolve(__dirname, '..');
const [outArg, dataArg] = process.argv.slice(2);
if (!outArg || !dataArg) { console.error('usage: node safari/build.js <outDir> <dataDir with jmdict-lite.json.gz, freq-lite.json.gz>'); process.exit(1); }
const OUT = path.resolve(outArg), EXT = path.join(OUT, 'extension');
const version = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8')).version;

const BG = ['lib/boot.js', 'lib/kana.js', 'lib/deinflect.js', 'lib/archive.js', 'lib/subtitles.js', 'lib/dictionary.js', 'lib/tokenizer.js',
  'lib/frequency.js', 'lib/shared.js', 'lib/engine.js', 'lib/sync.js', 'lib/jiten.js', 'lib/recommend.js', 'lib/settings.js', 'lib/safari-data.js', 'background.js'];
const CONTENT = ['lib/subtitles.js', 'content/content.js', 'content/subs.js'];
const FILES = [...new Set([...BG, ...CONTENT, 'pages/api.js', 'pages/safari-settings.html', 'pages/safari-settings.js', 'pages/ai-settings.js', 'pages/sub-settings.js', 'pages/freq-stats.js', 'pages/ui.css',
  'popup/popup.html', 'popup/popup.js'])];

const escape = s => s.replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
fs.rmSync(EXT, { recursive: true, force: true });
for (const f of FILES) {
  const src = path.join(SRC, f), dst = path.join(EXT, f);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let s = fs.readFileSync(src, 'utf8');
  if (f.endsWith('.js')) {
    // a non-ASCII char inside a regex /…/ or string is fine as \uXXXX; in a comment it's harmless too
    s = escape(s);
  } else if (f.endsWith('.html') && !/<meta charset/i.test(s)) s = s.replace(/<head>/i, '<head>\n<meta charset="utf-8">');
  fs.writeFileSync(dst, s);
}
for (const f of ['icon-48.png', 'icon-96.png', 'icon-128.png', 'icon-256.png', 'icon-512.png', 'icon.svg']) {
  fs.mkdirSync(path.join(EXT, 'icons'), { recursive: true });
  fs.copyFileSync(path.join(SRC, 'safari/icons', f), path.join(EXT, 'icons', f));
}
fs.mkdirSync(path.join(EXT, 'data'), { recursive: true });
for (const f of ['jmdict-lite.json.gz', 'freq-lite.json.gz']) fs.copyFileSync(path.join(path.resolve(dataArg), f), path.join(EXT, 'data', f));

const manifest = {
  manifest_version: 2,
  name: 'JP Reader',
  version,
  description: 'Highlights Japanese by what you know in Anki and shows your own subtitles on any video. Linked to the JP Reader Firefox extension.',
  permissions: ['storage', 'tabs', 'alarms', 'https://xpilndkmyysabeqrtine.supabase.co/*', 'https://olisett.github.io/*', 'https://api.anthropic.com/*', 'https://jimaku.cc/*'],
  background: { scripts: BG, persistent: false },
  content_scripts: [{ matches: ['<all_urls>'], js: CONTENT, run_at: 'document_idle', all_frames: true }],
  browser_action: { default_popup: 'popup/popup.html', default_icon: { 48: 'icons/icon-48.png', 96: 'icons/icon-96.png', 128: 'icons/icon-128.png' }, default_title: 'JP Reader' },
  options_ui: { page: 'pages/safari-settings.html', open_in_tab: true },
  icons: { 48: 'icons/icon-48.png', 96: 'icons/icon-96.png', 128: 'icons/icon-128.png', 256: 'icons/icon-256.png', 512: 'icons/icon-512.png' },
};
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(manifest, null, 2));
for (const f of ['build-ios.command', 'README.md']) fs.copyFileSync(path.join(SRC, 'safari', f), path.join(OUT, f));
fs.chmodSync(path.join(OUT, 'build-ios.command'), 0o755);
console.log(`Safari extension ${version} → ${EXT}`);
