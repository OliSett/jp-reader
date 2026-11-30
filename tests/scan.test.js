// Phone app: frequency profile, book frequency line, scanning photos of a paper book.
const { chromium, devices } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http'), z = require('zlib');
const SITE = process.argv[2] || '/tmp/sitebuild', OUT = '/home/claude/tests/shots';
const mime = f => ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.gz': 'application/gzip' }[path.extname(f)] || 'application/octet-stream');
http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(SITE, p);
  if (!fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': mime(f) }); fs.createReadStream(f).pipe(r);
}).listen(8812);
const freq = JSON.parse(z.gunzipSync(fs.readFileSync(SITE + '/data/freq.json.gz')));
const rows = (freq.rows || freq).slice(0, 2500).map(r => r[0]);
const errors = [];
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  let ocrSystem = '';
  await ctx.route('https://api.anthropic.com/**', route => {
    const body = JSON.parse(route.request().postData());
    ocrSystem = body.system;
    const input = { blocks: [{ text: '吾輩は猫である。名前はまだ無い。', box: [700, 50, 800, 900], vertical: true }, { text: 'どこで生れたかとんと見当がつかぬ。', box: [500, 50, 600, 900], vertical: true }] };
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'tool_use', id: 't', name: 'page_text', input }] }) });
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push('page: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|404|ERR_|Failed to load/.test(m.text())) errors.push('console: ' + m.text()); });
  await p.goto('http://localhost:8812/index.html#settings');
  await p.waitForFunction(() => document.getElementById('boot').style.display === 'none', null, { timeout: 120000 });
  const known = await p.evaluate(async words => {
    await browser.runtime.sendMessage({ type: 'saveSettings', settings: { aiKey: 'sk-ant-test' } });
    const r = await browser.runtime.sendMessage({ type: 'lookupWords', words });
    const keys = (r.r || r).map(x => x.key).filter(Boolean);
    await browser.runtime.sendMessage({ type: 'markKnown', keys, on: true });
    return keys.length;
  }, rows);
  console.log('marked known:', known);
  const t0 = Date.now();
  const prof = await p.evaluate(() => browser.runtime.sendMessage({ type: 'freqProfile' }));
  console.log('profile', Date.now() - t0, 'ms:', JSON.stringify({ ...prof.r, bands: prof.r.bands.slice(0, 5).map(x => Math.round(100 * x.known / x.total) + '%') }));
  // settings page card
  await p.evaluate(() => { location.hash = '#books'; }); await p.waitForTimeout(300);
  await p.evaluate(() => { location.hash = '#settings'; });
  await p.waitForTimeout(1500);
  const sf = p.frames().find(f => f.url().includes('settings.html'));
  await sf.waitForSelector('#freqstats .fs-stat', { timeout: 10000 });
  console.log('card:', (await sf.textContent('#freqstats')).slice(0, 260));
  await (await sf.$('#freqstats')).screenshot({ path: OUT + '/freq-card.png' });
  // books: scan a photo
  await p.evaluate(() => { location.hash = '#books'; });
  await p.waitForTimeout(1500);
  const bf = p.frames().find(f => f.url().includes('reader.html'));
  await bf.waitForSelector('text=Scan pages');
  console.log('profile line:', await bf.evaluate(() => (document.querySelector('.card') || {}).textContent));
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), bf.click('text=Scan pages')]);
  await chooser.setFiles({ name: 'page.png', mimeType: 'image/png', buffer: fs.readFileSync(SITE + '/icons/icon-180.png') });
  await bf.waitForSelector('dialog.scan[open]');
  await bf.fill('dialog.scan input[type=text]', '吾輩は猫である');
  await bf.click('dialog.scan >> text=Read text');
  await bf.waitForSelector('#text .jar-w', { timeout: 20000 });
  console.log('ocr prompt is book prompt:', /printed Japanese text/.test(ocrSystem));
  console.log('reader text:', (await bf.textContent('#text')).slice(0, 80), '| bar:', await bf.evaluate(() => [...document.querySelectorAll('.bar button')].map(b => b.textContent).join('|')));
  await p.screenshot({ path: OUT + '/scan-reader.png' });
  // add a second page from the reader
  const [ch2] = await Promise.all([p.waitForEvent('filechooser'), bf.click('.bar >> text=Add page')]);
  await ch2.setFiles({ name: 'p2.png', mimeType: 'image/png', buffer: fs.readFileSync(SITE + '/icons/icon-180.png') });
  await bf.waitForFunction(() => /ch=1/.test(location.hash) && document.querySelector('#text .jar-w'), null, { timeout: 20000 });
  console.log('page 2 open:', await bf.evaluate(() => location.hash + ' ' + document.querySelector('.bar select').options.length + ' pages'));
  // edit the page
  await bf.click('.bar >> text=Edit');
  await bf.fill('dialog.scan textarea', '直した文章です。');
  await bf.click('dialog.scan >> text=Save');
  await bf.waitForFunction(() => document.getElementById('text') && document.getElementById('text').textContent.includes('直した'), null, { timeout: 10000 });
  console.log('edited ok');
  // library card with frequency line
  await bf.evaluate(() => { location.hash = ''; });
  await bf.waitForFunction(() => /Typical word/.test(document.body.textContent), null, { timeout: 15000 });
  console.log('card:', await bf.evaluate(() => [...document.querySelectorAll('.book')].map(x => x.textContent).join(' || ')));
  await p.screenshot({ path: OUT + '/scan-library.png' });
  console.log('errors:', errors);
  await b.close(); process.exit(0);
})().catch(e => { console.log('FAIL', e.message, errors); process.exit(1); });
