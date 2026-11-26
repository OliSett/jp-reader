// Phone app in an emulated iPhone, with fake Claude / Jimaku / OPDS / Jellyfin servers.
const { chromium, devices } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const SITE = process.argv[2] || '/tmp/sitebuild';
const A = '/home/claude/tests/assets', OUT = '/home/claude/tests/shots';
const log = (...a) => console.log(...a);
const mime = f => ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.gz': 'application/gzip' }[path.extname(f)] || 'application/octet-stream');
const srv = http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(SITE, p);
  if (!fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': mime(f) }); fs.createReadStream(f).pipe(r);
}).listen(8811);
const errors = [];
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const calls = { claude: [], jimaku: [] };
  const srt = fs.readFileSync(path.join(A, 'Test Anime - 03.srt'), 'utf8');
  // --- fake services
  await ctx.route('https://api.anthropic.com/**', async route => {
    const body = JSON.parse(route.request().postData());
    calls.claude.push(body.tools[0].name);
    let input;
    if (body.tools[0].name === 'page_text') input = { blocks: [{ text: '大丈夫ですか？', box: [560, 100, 640, 380], vertical: true }, { text: '猫が本を読んでいた。', box: [60, 620, 470, 870], vertical: false }] };
    else {
      const surf = (body.messages[0].content.match(/Highlighted text: (.*)/) || [])[1];
      input = surf === '猫' ? { valid: true, word: '猫', reading: 'ねこ', meaning: 'cat', note: '' } : { valid: true, word: surf, reading: '', meaning: 'test meaning' };
    }
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: body.tools[0].name, input }] }) });
  });
  await ctx.route('https://jimaku.cc/**', route => {
    const u = route.request().url(); calls.jimaku.push(u.replace('https://jimaku.cc', '') + ' key=' + route.request().headers().authorization);
    if (u.includes('/api/entries/search')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 7, name: 'Test Anime', english_name: 'Test Anime', japanese_name: 'テストアニメ' }]) });
    if (u.includes('/api/entries/7/files')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ url: 'https://jimaku.cc/entry/7/download/Test%20Anime%20-%2002.srt', name: 'Test Anime - 02.srt', size: 100 }, { url: 'https://jimaku.cc/entry/7/download/Test%20Anime%20-%2003.srt', name: 'Test Anime - 03.srt', size: 200 }]) });
    if (u.includes('/download/')) return route.fulfill({ status: 200, contentType: 'text/plain', body: srt });
    route.fulfill({ status: 404 });
  });
  const feed = (entries) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Test library</title>${entries}</feed>`;
  await ctx.route('https://opds.test/**', route => {
    const u = route.request().url();
    if (!route.request().headers().authorization) return route.fulfill({ status: 401 });
    if (u.endsWith('/catalog')) return route.fulfill({ status: 200, contentType: 'application/atom+xml', headers: { 'access-control-allow-origin': '*' }, body: feed(`<entry><title>Manga</title><link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/manga"/></entry>`) });
    if (u.endsWith('/manga')) return route.fulfill({ status: 200, contentType: 'application/atom+xml', body: feed(`<entry><title>Test Manga Vol 1</title><author><name>Someone</name></author><link rel="http://opds-spec.org/acquisition" type="application/vnd.comicbook+zip" href="/dl/1"/></entry>`) });
    if (u.endsWith('/dl/1')) return route.fulfill({ status: 200, contentType: 'application/zip', headers: { 'content-disposition': 'attachment; filename="Test Manga Vol 1.cbz"' }, body: fs.readFileSync(path.join(A, 'manga.cbz')) });
    route.fulfill({ status: 404 });
  });
  await ctx.route('https://jf.test/**', route => {
    const u = route.request().url();
    const j = o => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
    if (u.endsWith('/Users/AuthenticateByName')) return j({ AccessToken: 'tok', User: { Id: 'u1' } });
    if (u.includes('/Views')) return j({ Items: [{ Id: 'lib', Name: 'Anime', Type: 'CollectionFolder' }] });
    if (u.includes('ParentId=lib')) return j({ Items: [{ Id: 'ser', Name: 'Test Anime', Type: 'Series' }] });
    if (u.includes('ParentId=ser')) return j({ Items: [{ Id: 'ep3', Name: 'Episode Three', Type: 'Episode', IndexNumber: 3, SeriesName: 'Test Anime', MediaType: 'Video' }] });
    if (u.includes('/Items/ep3')) return j({ MediaSources: [{ Id: 'ep3', MediaStreams: [{ Type: 'Subtitle', Language: 'jpn', Index: 2, IsTextSubtitleStream: true }] }] });
    if (u.includes('/Subtitles/2/')) return route.fulfill({ status: 200, contentType: 'text/plain', body: srt.replace('猫が', '犬が') });
    if (u.includes('/Videos/ep3/')) return route.fulfill({ status: 200, contentType: 'video/mp4', body: fs.readFileSync(path.join(A, 'test.mp4')) });
    route.fulfill({ status: 404 });
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push('page: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|404|ERR_|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await p.goto('http://localhost:8811/index.html#video');
  await p.waitForFunction(() => document.getElementById('boot').style.display === 'none', null, { timeout: 120000 });
  log('app started');
  await p.evaluate(async () => {
    await browser.runtime.sendMessage({ type: 'saveSettings', settings: { aiKey: 'sk-ant-test', jimakuKey: 'jk-test' } });
    JA.sync.enabled = () => true;
    JA.sync.queueAdd = async items => { window.__queued = (window.__queued || []).concat(items); };
  });
  const fr = () => p.frames().find(f => f.url().includes('video.html'));
  await p.waitForTimeout(800);
  let f = fr();
  // ---- 1. video + automatic Jimaku subtitles
  await f.setInputFiles('#vfile', { name: '[Grp] Test Anime - 03 (1080p).mp4', mimeType: 'video/mp4', buffer: fs.readFileSync(path.join(A, 'test.mp4')) });
  await f.waitForFunction(() => document.querySelectorAll('.cue').length === 3, null, { timeout: 15000 });
  await f.waitForFunction(() => document.querySelectorAll('.cue .jar-w').length > 3, null, { timeout: 15000 });
  log('jimaku auto:', await f.textContent('#names'), '| calls:', calls.jimaku.join(' ; '));
  log('track for native full screen:', await f.evaluate(() => { const t = document.querySelector('video track'); return !!t && video.textTracks[0].mode; }));
  await f.evaluate(() => { video.currentTime = 1.5; });
  await p.waitForTimeout(600);
  await p.screenshot({ path: OUT + '/1-video.png' });
  // ---- 2. subtitle look
  await f.click('#styleBtn');
  await f.fill('#stSize', '150'); await f.dispatchEvent('#stSize', 'input');
  await f.selectOption('#stFont', 'serif'); await f.dispatchEvent('#stFont', 'input');
  await f.fill('#stPos', '30'); await f.dispatchEvent('#stPos', 'input');
  log('style:', await f.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--subscale'), getComputedStyle(document.documentElement).getPropertyValue('--subpos'), overlay.className]));
  await p.screenshot({ path: OUT + '/2-style.png' });
  await f.click('#stClose');
  // ---- 3. full screen keeps subtitles; tab bar hidden
  await f.click('#full');
  await p.waitForTimeout(500);
  log('fullscreen:', await f.evaluate(() => document.body.classList.contains('fs')), 'tab bar hidden:', await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display === 'none'), 'overlay line:', await f.evaluate(() => overlay.textContent));
  await p.screenshot({ path: OUT + '/3-fullscreen.png' });
  await f.click('#fsExit'); await p.waitForTimeout(300);
  log('after exit:', await f.evaluate(() => document.body.classList.contains('fs')), await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display));
  // ---- 4. sidebar optional
  await f.click('#sideBtn');
  log('sidebar hidden:', await f.evaluate(() => getComputedStyle(document.querySelector('.side')).display === 'none'));
  await f.click('#sideBtn');
  // ---- 5. select lines → add words
  await f.click('#selBtn');
  await f.click('.cue[data-i="0"]'); await f.click('.cue[data-i="2"]');
  log('selected:', await f.textContent('#selCount'));
  await f.click('#selAdd');
  await p.waitForTimeout(300);
  log('add dialog:', await f.textContent('#addTitle'), '|', await f.$$eval('#addList .it b', x => x.map(y => y.textContent).join(' ')));
  await p.screenshot({ path: OUT + '/4-addwords.png' });
  await f.click('#addGo');
  await f.waitForFunction(() => /Sent|Added|skipped|Link/.test(document.getElementById('addMsg').textContent), null, { timeout: 10000 });
  log('add result:', await f.textContent('#addMsg'), '| queued:', await p.evaluate(() => (window.__queued || []).map(i => i.word + '/' + i.sentence.slice(0, 8) + '/' + i.source).join(' , ')));
  await p.waitForTimeout(1600);
  // ---- 6. AI popup (tool-use answer)
  await f.click('.cue[data-i="0"] .jar-w >> nth=0');
  await p.waitForTimeout(1200);
  log('AI line:', await f.evaluate(() => { const t = document.querySelector('#jar-host').shadowRoot.querySelector('.tip .ai'); return t ? t.textContent : 'none'; }));
  // ---- 7. Jimaku manual dialog
  await f.evaluate(() => document.querySelector('#jar-host') && window.__jar.hideTip());
  await f.click('#jimakuBtn');
  await f.waitForFunction(() => document.querySelectorAll('#jlist .it').length > 0, null, { timeout: 8000 });
  await f.click('#jlist .it >> nth=0');
  await f.waitForFunction(() => /\d file/.test(document.getElementById('jmsg').textContent), null, { timeout: 8000 });
  log('jimaku files:', await f.$$eval('#jlist .it', x => x.map(y => y.textContent).join(' | ')));
  await p.screenshot({ path: OUT + '/5-jimaku.png' });
  await f.click('#jclose');
  // ---- 8. Jellyfin
  await f.click('#libBtn');
  await f.fill('#jfUrl', 'https://jf.test'); await f.fill('#jfUser', 'me'); await f.fill('#jfPass', 'pw');
  await f.click('#jfLogin');
  await f.waitForFunction(() => document.querySelectorAll('#libList .it').length, null, { timeout: 8000 });
  await f.click('#libList .it'); await f.waitForFunction(() => /Test Anime/.test(document.getElementById('libList').textContent), null, { timeout: 8000 });
  await f.click('#libList .it'); await f.waitForFunction(() => /Episode Three/.test(document.getElementById('libList').textContent), null, { timeout: 8000 });
  await p.screenshot({ path: OUT + '/6-jellyfin.png' });
  await f.click('#libList .it');
  await f.waitForFunction(() => /犬が/.test(document.getElementById('transcript').textContent), null, { timeout: 10000 });
  log('jellyfin play:', await f.evaluate(() => video.src.replace(/api_key=[^&]+/, 'api_key=…').slice(0, 90)), '| subs from episode:', await f.textContent('#names'));
  // ---- 9. manga with OCR, and OPDS
  await p.evaluate(() => { location.hash = 'books'; });
  await p.waitForTimeout(1200);
  const rf = () => p.frames().find(x => x.url().includes('reader.html'));
  let r = rf();
  await r.click('text=📚 Library links');
  await r.fill('input[placeholder^="Name"]', 'Home server');
  await r.fill('input[placeholder^="OPDS"]', 'https://opds.test/catalog');
  await r.fill('input[placeholder^="User"]', 'me'); await r.fill('input[placeholder^="Password"]', 'pw');
  await r.click('button:text("Add")');
  await r.waitForSelector('text=📚 Home server');
  await r.click('text=📚 Home server');
  await r.waitForSelector('text=Manga'); await r.click('button:text("Open")');
  await r.waitForSelector('text=Test Manga Vol 1');
  await p.screenshot({ path: OUT + '/7-opds.png' });
  await r.click('button:text("Add manga")');
  await r.waitForSelector('button:text("Added ✓")', { timeout: 10000 });
  await r.click('button:text("← Back")'); await r.click('button:text("← Back")'); await r.click('button:text("← Books")');
  await r.waitForSelector('text=Test Manga Vol 1');
  log('library:', await r.$$eval('.book h3', x => x.map(y => y.textContent).join(' | ')), '|', await r.$$eval('.book .au', x => x.map(y => y.textContent).join(' | ')));
  await r.click('.book >> nth=0 >> button:text("Read")');
  await r.waitForFunction(() => document.querySelectorAll('.mbox').length >= 4, null, { timeout: 15000 });
  await r.waitForFunction(() => document.querySelectorAll('.mbox .jar-w').length > 0, null, { timeout: 10000 });
  log('manga OCR boxes:', await r.$$eval('.mbox', x => x.length), 'highlighted words:', await r.$$eval('.mbox .jar-w', x => x.map(y => y.textContent).join(' ')), '| claude calls:', calls.claude.filter(c => c === 'page_text').length);
  await p.screenshot({ path: OUT + '/8-manga.png' });
  // reopening uses the cache (no new OCR calls)
  const n0 = calls.claude.filter(c => c === 'page_text').length;
  await r.click('button:text("← Books")'); await r.waitForTimeout(500);
  await r.click('.book >> nth=0 >> button:text("Continue"), .book >> nth=0 >> button:text("Read")').catch(async () => { await r.click('.book >> nth=0 >> .row .btn >> nth=0'); });
  await r.waitForFunction(() => document.querySelectorAll('.mbox').length >= 2, null, { timeout: 10000 });
  log('OCR cached on reopen:', calls.claude.filter(c => c === 'page_text').length === n0);
  log('ERRORS:', errors.length ? errors.join('\n') : 'none');
  await b.close(); srv.close();
})().catch(e => { console.error('FAIL', e); console.log('ERRORS:', errors.join('\n')); process.exit(1); });
