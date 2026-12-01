const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = '/home/claude/jp-reader-safari/extension', HERE = __dirname + '/saf';
const man = JSON.parse(fs.readFileSync(EXT + '/manifest.json'));
const bgT = man.background.scripts.map(s => `<script src="/ext/${s}"></script>`).join('');
const ctT = man.content_scripts[0].js.map(s => `<script src="/ext/${s}"></script>`).join('');
const pageHtml = body => `<!doctype html><html><head><meta charset="utf-8"><title>t</title><script src="/shim.js"></script>
<script>browser.storage.local.set({settings:{aiKey:'k',aiHover:true,lookupKey:'Shift',hoverPopup:false,trackSeen:true}});</script>${bgT}<script>__phase('ct')</script></head>
<body style="font-size:28px">${body}${ctT}</body></html>`;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 900, height: 700 } });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  let aiMode = 'invalid-noproof';
  await page.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.host === 'api.anthropic.com') {
      const body = JSON.parse(r.request().postData());
      const surf = (body.messages[0].content.match(/Highlighted text: (.*)/) || [])[1];
      const input = aiMode === 'invalid-noproof' ? { boundary: 'x', valid: false, word: surf, meaning: 'cat', part_of: '' }
        : { boundary: 'x', valid: false, word: surf, meaning: '', part_of: '猫で', actual_text: '猫で', actual_word: '猫', actual_reading: 'ねこ', actual_meaning: 'sensitive to hot food' };
      return r.fulfill({ json: { content: [{ type: 'tool_use', id: 't', name: 'word_check', input }] } });
    }
    if (u.host !== 'saf.test') return r.abort();
    if (u.pathname === '/a.html') return r.fulfill({ body: pageHtml('<p id=p>猫が好きです。猫は可愛い。犬も猫も好き。</p>'), contentType: 'text/html' });
    const f = u.pathname.startsWith('/ext/') ? path.join(EXT, u.pathname.slice(5)) : path.join(HERE, u.pathname);
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
    return r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.js') ? 'application/javascript' : 'text/html' });
  });
  await page.goto('http://saf.test/a.html');
  await page.waitForFunction(() => window.__jar, null, { timeout: 15000 });
  for (let i = 0; i < 60; i++) { const st = await page.evaluate(() => browser.runtime.sendMessage({ type: 'getState' })); if (st && st.r && st.r.dict) break; await page.waitForTimeout(1000); }
  await page.evaluate(() => window.__jar.parsePage(document.getElementById('p')));
  await page.waitForSelector('.jar-w');
  const cat = await page.$('.jar-w');
  console.log('word:', await cat.textContent(), await cat.getAttribute('class'));
  // plain hover: popup off without key
  await cat.hover(); await page.waitForTimeout(600);
  console.log('tip without key:', await page.evaluate(() => getComputedStyle(window.__jar.ui().tip).display));
  // hold shift
  await page.mouse.move(0, 0); await page.keyboard.down('Shift');
  const bx = await cat.boundingBox(); await page.mouse.move(bx.x + 5, bx.y + 5); await page.waitForTimeout(300);
  console.log('tip with shift:', await page.evaluate(() => getComputedStyle(window.__jar.ui().tip).display));
  await page.waitForTimeout(1200);
  await page.keyboard.up('Shift');
  console.log('after lookup:', await cat.getAttribute('class'), '| tip text:', (await page.evaluate(() => window.__jar.ui().tip.textContent)).slice(0, 140));
  console.log('all 猫 spans seen:', await page.$$eval('.jar-w', xs => xs.filter(x => x.textContent === '猫').map(x => x.classList.contains('jar-seen'))));
  console.log('store:', await page.evaluate(() => JSON.stringify(__store.seenWords)));
  // another page (new source) with the word twice
  await page.evaluate(() => { window.__jar.clearPage(); document.getElementById('p').textContent = '猫と猫。'; window.__jarSeenKey = () => 'other'; return window.__jar.parsePage(document.getElementById('p')); });
  await page.waitForTimeout(1200);
  // and re-parsing the same source does not count again
  await page.evaluate(() => { window.__jar.clearPage(); return window.__jar.parsePage(document.getElementById('p')); });
  await page.waitForTimeout(1200);
  console.log('after second media:', await page.evaluate(() => JSON.stringify(__store.seenWords)), await page.evaluate(() => (window.__jar.words.get(document.querySelector('.jar-w').dataset.k) || {}).sc));
  // AI said not valid but gave no overlapping word: highlight must stay
  const n0 = await page.$$eval('.jar-w', x => x.length);
  await page.keyboard.down('Shift'); const c2 = await page.$('.jar-w'); const b2 = await c2.boundingBox(); await page.mouse.move(b2.x + 3, b2.y + 3); await page.waitForTimeout(800); await page.keyboard.up('Shift');
  console.log('AI no proof → spans', n0, '→', await page.$$eval('.jar-w', x => x.length), '| tip:', (await page.evaluate(() => window.__jar.ui().tip.querySelector('.ai').textContent)));
  // AI names an overlapping word: highlight replaced, then "Keep" restores it
  aiMode = 'proof';
  await page.evaluate(() => { window.__jar.clearPage(); document.getElementById('p').textContent = '彼は猫です。'; window.__jarSeenKey = () => 'third'; return window.__jar.parsePage(document.getElementById('p')); });
  await page.waitForTimeout(800);
  const target = (await page.$$('.jar-w')).find(async x => true);
  const all = await page.$$('.jar-w'); let neko; for (const x of all) if ((await x.textContent()) === '猫') neko = x;
  await page.keyboard.down('Shift'); const b3 = await neko.boundingBox(); await page.mouse.move(b3.x + 3, b3.y + 3); await page.waitForTimeout(900); await page.keyboard.up('Shift');
  console.log('proof tip:', await page.evaluate(() => window.__jar.ui().tip.textContent));
  await page.evaluate(() => [...window.__jar.ui().tip.querySelectorAll('button')].find(b => /Keep/.test(b.textContent)).click());
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__jar.clearPage(); return window.__jar.parsePage(document.getElementById('p')); }); await page.waitForTimeout(600);
  console.log('fresh parse:', await page.$$eval('.jar-w', xs => xs.map(x => x.textContent).join(',')));
  console.log('after keep:', await page.$$eval('.jar-w', xs => xs.map(x => x.textContent).join(',')), await page.evaluate(() => Object.keys(__store).filter(k => k.startsWith('aiKeep')).length));
  console.log('errors:', errs);
  await b.close();
})();
