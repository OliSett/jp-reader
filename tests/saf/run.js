const { chromium, devices } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = '/home/claude/jp-reader-safari/extension', HERE = __dirname;
const srt = fs.readFileSync(path.join(HERE, '../assets/Test Anime - 03.srt'));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const jim = [];
  await page.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.host === 'jimaku.cc') {
      jim.push(u.pathname + u.search + ' auth=' + r.request().headers().authorization);
      if (u.pathname.includes('/search')) return r.fulfill({ json: [{ id: 7, name: 'Kono Subarashii Sekai ni Shukufuku wo!', japanese_name: 'この素晴らしい世界に祝福を！' }] });
      if (u.pathname.endsWith('/files')) return r.fulfill({ json: [{ name: 'Konosuba - 02.srt', url: 'https://jimaku.cc/f/2.srt' }, { name: 'Konosuba - 03.srt', url: 'https://jimaku.cc/f/3.srt' }] });
      return r.fulfill({ body: srt, contentType: 'text/plain' });
    }
    if (u.host !== 'saf.test') return r.abort();
    const f = u.pathname.startsWith('/ext/') ? path.join(EXT, u.pathname.slice(5)) : path.join(HERE, u.pathname);
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
    const type = f.endsWith('.js') ? 'application/javascript' : f.endsWith('.html') ? 'text/html' : f.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream';
    return r.fulfill({ body: fs.readFileSync(f), contentType: type });
  });
  await page.goto('http://saf.test/page.html');
  await page.waitForFunction(() => window.__jar, null, { timeout: 15000 });
  // wait for the dictionary
  for (let i = 0; i < 60; i++) { const st = await page.evaluate(() => browser.runtime.sendMessage({ type: 'getState' })); if (st && st.ok && st.r.dict) break; await page.waitForTimeout(1000); }
  const tok = await page.evaluate(() => browser.runtime.sendMessage({ type: 'tokenize', texts: ['（めぐみん）本当にいますか？', '今夜は本当に月がキレイ…', '（カズマ）ヒイイッ！'] }));
  console.log('analyze:', JSON.stringify(tok).slice(0,1500));
  await page.evaluate(() => document.getElementById('v').play().catch(() => {}));
  await page.evaluate(() => browser.runtime.sendMessage({ type: 'subsStart' }));
  await page.waitForTimeout(2500);
  console.log('panel:', await page.evaluate(() => !!document.getElementById('jar-subside')));
  console.log('info:', await page.evaluate(() => document.querySelector('#jar-subside .jsb-info').textContent));
  console.log('jimaku tool:', await page.evaluate(() => [...document.querySelectorAll('#jar-subside .jsb-tool')].map(e => e.hidden + ':' + e.textContent.slice(0, 120))));
  console.log('jimaku calls:', jim);
  console.log('cues:', await page.evaluate(() => document.querySelectorAll('#jar-subside .jsb-cue').length));
  // look settings
  await page.evaluate(() => [...document.querySelectorAll('#jar-subside button')].find(b => b.textContent === 'Aa').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => { const r = document.querySelector('#jar-subside .jsb-tool:not([hidden]) input[type=range]'); r.value = '150'; r.dispatchEvent(new Event('input')); [...document.querySelectorAll('#jar-subside .jsb-tool:not([hidden]) input[type=checkbox]')][0].click(); });
  await page.waitForTimeout(500);
  console.log('style:', await page.evaluate(() => { const o = document.getElementById('jar-subov'); return o && [o.style.getPropertyValue('--jar-sc'), o.className, getComputedStyle(o.querySelector('.jar-line')).fontSize, o.querySelector('.jar-line').textContent]; }));
  console.log('stored:', await page.evaluate(() => JSON.stringify(__store.subStyle)));
  await page.screenshot({ path: path.join(HERE, 'shot.png') });
  console.log('errors:', errs);
  await b.close();
})();
