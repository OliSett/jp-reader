/* E-book reader: library with whole-book coverage, and a reading view with highlighting. */
const app = document.getElementById('app');
let books = [];          // metadata list (kv 'books')
let current = null;      // { meta, book, ch }
let blobCache = new Map();
let settings = null;
let profile = null;       // how common the words you know are (frequency list)

const pct = v => (v === null || v === undefined ? '–' : `${Math.round(v * 10) / 10}%`);
const save = () => JA.dict.idbSet('books', books);
const metaOf = id => books.find(b => b.id === id);

async function init() {
  settings = (await bg('getState')).settings;
  books = (await JA.dict.idbGet('books')) || [];
  bg('freqProfile').then(p => { profile = p; if (!current) showLibrary(); }).catch(() => {});
  route();
  checkInbox();
}
window.addEventListener('hashchange', route);
function route() {
  const m = location.hash.match(/book=([^&]+)(?:&ch=(\d+))?/);
  if (m && metaOf(m[1])) openBook(m[1], m[2] !== undefined ? +m[2] : null);
  else showLibrary();
}

// ---------------- library ----------------
function showLibrary() {
  if (window.__jar) window.__jar.clearPage();
  document.body.className = 'lib';
  current = null;
  // iPhone's file picker greys out .epub when filtered, so the phone app accepts any file
  const input = h('input', { type: 'file', accept: JA.platform === 'web' ? null : '.epub,.cbz,.zip', multiple: true, style: { display: 'none' }, onchange: e => addFiles([...e.target.files]) });
  const drop = h('div', { class: 'drop' }, 'Drop .epub books or .cbz / .zip manga here, or ', h('a', { href: '#', onclick: e => { e.preventDefault(); input.click(); } }, 'choose files'), '. Books stay on this computer.', input);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files].filter(f => /\.(epub|cbz|zip)$/i.test(f.name))); });
  // books you've started first (most recently read on top), then the rest by how much you already know
  const started = b => !!b.opened || (b.pos && (b.pos.ch > 0 || b.pos.frac > 0.02));
  const byCoverage = (a, b) => (b.stats ? b.stats.coverage : -1) - (a.stats ? a.stats.coverage : -1);
  const reading = books.filter(started).sort((a, b) => (b.opened || 0) - (a.opened || 0) || byCoverage(a, b));
  const notStarted = books.filter(b => !started(b)).sort(byCoverage);
  const section = (title, list) => list.length ? [h('h2', { style: { margin: '18px 0 10px' } }, title), h('div', { class: 'books' }, list.map(bookCard))] : null;
  const list = books.length
    ? h('div', null, section('Continue reading', reading), section(reading.length ? 'Not started — most known first' : 'Your books — most known first', notStarted))
    : h('p', { class: 'hint' }, 'No books yet.');
  app.replaceChildren(h('div', { class: 'wrap' },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } }, h('h1', { style: { flex: 1 } }, 'Books'),
      h('button', { class: 'btn', title: 'Photograph pages of a paper book: the text is read with OCR', onclick: () => pickPhotos() }, 'Scan pages'),
      h('button', { class: 'btn g', title: 'Your own library server (Komga, Kavita, Calibre-Web…)', onclick: showLibraries }, 'Library links')),
    h('p', { class: 'sub' }, 'Read EPUBs and manga with your Anki words highlighted, and see how much of each book you already know before you start. Manga pages are read with OCR when you open a chapter. Reading a paper book? Scan pages takes photos and turns them into text you can tap.'),
    profileLine(), drop, h('div', { id: 'msg', class: 'status' }), list));
}

// ---------------- word frequency ----------------
const rk = n => (n ? '#' + n.toLocaleString() : '–');
/** "Typical word #1,200 · typical unknown word #6,800 · easier than your level" */
function freqLine(f) {
  const parts = [`Typical word ${rk(f.median)}`];
  if (f.unknownMedian) parts.push(`typical unknown word ${rk(f.unknownMedian)}`);
  if (profile && profile.median && f.median) {
    const r = f.median / profile.median;
    parts.push(r <= 0.8 ? 'easier than the words you know' : r >= 1.25 ? 'harder than the words you know' : 'close to your level');
  }
  return parts.join(' · ');
}
function profileLine() {
  if (!profile || !profile.words) return null;
  return h('div', { class: 'card', style: { padding: '12px 16px', display: 'flex', gap: '22px', flexWrap: 'wrap', alignItems: 'baseline' } },
    h('div', null, h('b', { style: { fontSize: '20px' } }, rk(profile.median)), h('span', { class: 'hint' }, ' typical rank of the words you know')),
    profile.solidTo ? h('div', null, h('b', { style: { fontSize: '20px' } }, rk(profile.solidTo)), h('span', { class: 'hint' }, ' you know most words up to here')) : null,
    h('div', { class: 'hint' }, `${profile.words.toLocaleString()} words with a frequency rank`));
}

// ---------------- scanned pages (photos of a paper book) ----------------
/** Choose photos (on a phone: take them with the camera), then where they go. */
function pickPhotos(bookId) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
  input.addEventListener('change', () => { const files = [...input.files]; input.remove(); if (files.length) choosePhotoBook(files, bookId); });
  document.body.append(input);
  input.click();
}
function choosePhotoBook(files, bookId) {
  const photoBooks = books.filter(b => b.photo).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  if (bookId) { scanPhotos(files, bookId); return; }
  const sel = h('select', null, ...photoBooks.map(b => h('option', { value: b.id }, b.title)), h('option', { value: '' }, 'New book…'));
  const name = h('input', { type: 'text', placeholder: 'Book title', value: '' });
  const nameRow = h('div', { class: 'row' }, h('label', null, 'Title'), name);
  const sync = () => { nameRow.hidden = !!sel.value; };
  sel.addEventListener('change', sync);
  const dlg = h('dialog', { class: 'scan' },
    h('h3', null, `Add ${files.length} photo${files.length === 1 ? '' : 's'}`),
    h('p', { class: 'hint' }, 'Each photo becomes a page. Put them in a book you are already scanning, or start a new one.'),
    h('div', { class: 'row' }, h('label', null, 'Book'), sel), nameRow,
    h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
      h('button', { class: 'btn g', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn', onclick: () => { dlg.close(); scanPhotos(files, sel.value || null, name.value.trim()); } }, 'Read text')));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  sync();
  dlg.showModal();
  if (!photoBooks.length) name.focus();
}

/** OCR the photos one by one and add them as pages, then open the first new page. */
async function scanPhotos(files, bookId, title) {
  let meta = bookId ? metaOf(bookId) : null;
  const status = h('div', { class: 'scanmsg' });
  document.body.append(status);
  const show = (t, cls) => { status.className = 'scanmsg' + (cls ? ' ' + cls : ''); status.textContent = t; };
  try {
    if (!meta) {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      meta = { id, photo: true, title: title || `Scanned ${new Date().toLocaleDateString()}`, author: '', added: Date.now(), chapters: [], cover: null, pos: { ch: 0, frac: 0 }, vertical: false };
      books.push(meta);
      await JA.dict.idbSet('photopages:' + id, []);
    }
    const pages = (await JA.dict.idbGet('photopages:' + meta.id)) || [];
    const first = pages.length;
    let failed = 0;
    for (let i = 0; i < files.length; i++) {
      show(`Reading photo ${i + 1} of ${files.length}…`);
      try {
        const img = await JA.manga.pageForOcr(files[i], 1568);
        const blocks = await bg('ocrPage', { image: img.data, kind: 'book' });
        const text = blocks.map(b => b.text).join('\n');
        if (!text.trim()) { failed++; continue; }
        pages.push({ text, at: Date.now() });
        if (!meta.cover) meta.cover = await thumb(files[i]);
        await JA.dict.idbSet('photopages:' + meta.id, pages);
      } catch (e) {
        failed++;
        if (/key|API|401|credit/i.test(e.message)) throw e;
        show(`Photo ${i + 1}: ${e.message}`, 'bad');
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    await rebuildPhotoBook(meta, pages);
    const added = pages.length - first;
    show(added ? `Added ${added} page${added === 1 ? '' : 's'}${failed ? ` (${failed} without readable text)` : ''}.` : 'No text found in those photos.', added ? 'ok' : 'bad');
    setTimeout(() => status.remove(), 3000);
    if (!pages.length) { books = books.filter(b => b !== meta); await save(); return; }
    if (added) { current = null; location.hash = `book=${meta.id}&ch=${first}`; if (location.hash === `#book=${meta.id}&ch=${first}`) route(); }
    else if (!current) showLibrary();
  } catch (e) {
    show(e.message, 'bad');
    setTimeout(() => status.remove(), 6000);
    if (meta && !meta.chapters.length) { books = books.filter(b => b !== meta); await save(); }
  }
}
async function rebuildPhotoBook(meta, pages) {
  meta.chapters = pages.map((p, i) => ({ href: `c${i}.xhtml`, title: `Page ${i + 1}` }));
  const buf = await JA.epub.fromPages(meta.title, pages.map((p, i) => ({ title: `Page ${i + 1}`, text: p.text })));
  await JA.dict.idbSet('bookdata:' + meta.id, buf);
  await save();
  analyze(meta.id);
}
/** Fix a page the OCR got wrong. */
async function editPhotoPage(meta, ch) {
  const pages = (await JA.dict.idbGet('photopages:' + meta.id)) || [];
  if (!pages[ch]) return;
  const ta = h('textarea', { style: { width: '100%', height: '50vh', fontSize: '16px', fontFamily: 'inherit' } }, pages[ch].text);
  const dlg = h('dialog', { class: 'scan' }, h('h3', null, `Page ${ch + 1}`), ta,
    h('div', { class: 'row', style: { justifyContent: 'space-between' } },
      h('button', { class: 'btn g', onclick: async () => { if (!confirm('Remove this page?')) return; pages.splice(ch, 1); dlg.close(); await finish(Math.max(0, ch - 1)); } }, 'Remove page'),
      h('span', null, h('button', { class: 'btn g', onclick: () => dlg.close() }, 'Cancel'), ' ',
        h('button', { class: 'btn', onclick: async () => { pages[ch].text = ta.value; dlg.close(); await finish(ch); } }, 'Save'))));
  const finish = async go => {
    await JA.dict.idbSet('photopages:' + meta.id, pages);
    if (!pages.length) { books = books.filter(b => b !== meta); await save(); location.hash = ''; return; }
    await rebuildPhotoBook(meta, pages);
    current = null;
    openBook(meta.id, go);
  };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// ---------------- library links (OPDS) ----------------
const libsKey = 'libraries';
async function getLibs() { return (await JA.dict.idbGet(libsKey)) || []; }
async function showLibraries() {
  if (window.__jar) window.__jar.clearPage();
  const libs = await getLibs();
  const msg = h('div', { class: 'status' });
  const f = { name: h('input', { type: 'text', placeholder: 'Name, e.g. My manga' }), url: h('input', { type: 'text', placeholder: 'OPDS address, e.g. https://komga.example.com/opds/v1.2/catalog' }), user: h('input', { type: 'text', placeholder: 'User name (if needed)', autocomplete: 'off' }), pass: h('input', { type: 'password', placeholder: 'Password (if needed)', autocomplete: 'off' }) };
  const add = async () => {
    const lib = { id: Date.now().toString(36), name: f.name.value.trim() || 'Library', url: f.url.value.trim(), user: f.user.value.trim(), pass: f.pass.value };
    if (!/^https?:\/\//.test(lib.url)) { say(msg, 'Enter the full address, starting with https://', 'bad'); return; }
    say(msg, 'Checking…');
    try { await JA.opds.feed(lib); } catch (e) { say(msg, e.message, 'bad'); return; }
    await JA.dict.idbSet(libsKey, [...libs, lib]);
    showLibraries();
  };
  app.replaceChildren(h('div', { class: 'wrap' },
    h('button', { class: 'btn g', onclick: () => showLibrary() }, '← Books'),
    h('h1', null, 'Library links'),
    h('p', { class: 'sub' }, 'Add the OPDS link of a library you run — Komga, Kavita, Calibre-Web and most comic/e-book servers have one. Then browse it here and tap a book or manga volume to add it. (The server has to allow this app: in Komga/Kavita that is the CORS setting with this site\'s address.)'),
    libs.length ? h('div', { class: 'card' }, libs.map(l => h('div', { class: 'row', style: { justifyContent: 'space-between' } },
      h('a', { href: '#', onclick: e => { e.preventDefault(); browseLib(l); } }, l.name), h('span', { class: 'hint' }, l.url),
      h('button', { class: 'btn g', onclick: async () => { await JA.dict.idbSet(libsKey, libs.filter(x => x.id !== l.id)); showLibraries(); } }, 'Remove')))) : null,
    h('div', { class: 'card', style: { marginTop: '14px' } }, h('h2', null, 'Add a link'),
      h('div', { style: { display: 'grid', gap: '8px' } }, f.name, f.url, f.user, f.pass, h('div', null, h('button', { class: 'btn', onclick: add }, 'Add'))), msg)));
}
async function browseLib(lib, url, trail = []) {
  const msg = h('div', { class: 'status' }, 'Loading…');
  const back = h('button', { class: 'btn g', onclick: () => (trail.length ? browseLib(lib, trail[trail.length - 1].url, trail.slice(0, -1)) : showLibraries()) }, '← Back');
  app.replaceChildren(h('div', { class: 'wrap' }, back, h('h1', null, lib.name), msg));
  let page;
  try { page = await JA.opds.feed(lib, url); } catch (e) { say(msg, e.message, 'bad'); return; }
  const here = url || lib.url;
  const rows = page.entries.map(e => h('div', { class: 'book', style: { padding: '12px' } },
    e.cover ? h('img', { src: e.cover, alt: '', style: { width: '64px', height: '92px' }, onerror: ev => ev.target.remove() }) : h('div', { class: 'nocover', style: { width: '64px', height: '92px' } }, e.nav ? '…' : '本'),
    h('div', { style: { flex: 1, minWidth: 0 } }, h('h3', null, e.title), h('div', { class: 'au' }, e.author || e.summary || ''),
      e.nav ? h('button', { class: 'btn g', onclick: () => browseLib(lib, e.nav, [...trail, { url: here }]) }, 'Open') : null,
      ...e.files.map(fl => h('button', { class: 'btn', style: { marginRight: '6px' }, onclick: async ev => {
        ev.target.disabled = true; ev.target.textContent = 'Downloading…';
        try {
          const d = await JA.opds.download(lib, fl, e.title);
          await addBook(d.buf, d.name, { quiet: true });
          ev.target.textContent = 'Added';
        } catch (err) { ev.target.textContent = err.message; }
      } }, 'Add ' + (/epub/.test(fl.type) ? 'EPUB' : 'manga'))))));
  msg.textContent = page.entries.length ? '' : 'Nothing here.';
  app.querySelector('.wrap').append(h('div', { class: 'books' }, rows),
    page.next ? h('div', { class: 'row' }, h('button', { class: 'btn g', onclick: () => browseLib(lib, page.next, [...trail, { url: here }]) }, 'More ›')) : null);
}

function bookCard(b) {
  const st = b.stats;
  const cover = b.cover ? h('img', { src: b.cover, alt: '' }) : h('div', { class: 'nocover' }, '本');
  if (b.photo) b.author = `${b.chapters.length} scanned page${b.chapters.length === 1 ? '' : 's'}`;
  const needLine = st ? Object.entries(st.need).map(([t, n]) => (n === null ? null : n === 0 ? `${t}%: already there` : `${t}%: learn ${n} words`)).filter(Boolean).join(' · ') : '';
  const card = h('div', { class: 'book' }, cover,
    h('div', { style: { flex: '1', minWidth: '0' } },
      h('h3', null, b.title), h('div', { class: 'au' }, b.author || ''),
      st ? [
        h('div', { class: 'cov' }, h('b', null, pct(st.coverage)), h('span', { class: 'hint' }, 'of the running text is words you know')),
        h('div', { class: 'meter' }, h('i', { style: { width: Math.min(100, st.coverage) + '%' } })),
        h('div', { class: 'need' }, `${st.uniqueWords.toLocaleString()} different words, ${st.uniqueKnown.toLocaleString()} known · ${st.tokens >= 1000 ? Math.round(st.tokens / 1000) + 'k' : st.tokens} words long`),
        h('div', { class: 'need' }, needLine),
        st.freq ? h('div', { class: 'need', title: 'Frequency rank: 1 is the most common word in Japanese. "Typical" is the median of the book\'s different words.' }, freqLine(st.freq)) : null,
      ] : h('div', { class: 'hint', id: 'an-' + b.id }, b.analyzing ? 'Checking coverage…' : 'Coverage not checked yet.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => { location.hash = `book=${b.id}`; } }, b.pos && b.pos.ch ? `Continue (ch. ${b.pos.ch + 1})` : 'Read'),
        b.photo ? h('button', { class: 'btn g', onclick: () => pickPhotos(b.id) }, 'Add pages') : null,
        st ? h('button', { class: 'btn g', onclick: () => wordsToLearn(b) }, 'Words to learn') : null,
        h('button', { class: 'btn g', onclick: () => analyze(b.id) }, st ? 'Re-check' : 'Check coverage'),
        st ? h('button', { class: 'btn g', onclick: e => toggleDetail(b, e.target.closest('.book')) }, 'Details') : null,
        h('button', { class: 'btn g', title: 'Remove from library', onclick: () => removeBook(b) }, '✕'))));
  return card;
}

function toggleDetail(b, card) {
  const next = card.nextElementSibling;
  if (next && next.classList.contains('detail')) { next.remove(); return; }
  const st = b.stats;
  const rows = st.unknown.slice(0, 40).map(w => h('tr', null,
    h('td', { style: { fontSize: '16px' } }, w.word),
    h('td', null, w.reading),
    h('td', null, (w.kanji ? w.kanji + ' — ' : '') + (w.meaning || '').slice(0, 60)),
    h('td', null, String(w.count)),
    h('td', { class: 'hint' }, w.rank ? `#${w.rank.toLocaleString()}` : '')));
  const chapters = st.chapters.filter(c => c.tokens > 3).map(c => h('div', { class: 'chap' },
    h('span', { class: 'hint' }, c.title),
    h('div', { class: 'meter' }, h('i', { style: { width: (c.coverage || 0) + '%' } })),
    h('span', null, pct(c.coverage))));
  const d = h('div', { class: 'card detail' },
    h('h2', null, 'Chapters'), chapters,
    h('h2', { style: { marginTop: '16px' } }, 'Most frequent words you don\'t know in this book'),
    h('table', null,
      h('thead', null, h('tr', null, ['Word', 'Reading', 'Meaning', 'Times in book', 'Rank'].map(x => h('th', null, x)))),
      h('tbody', null, rows)));
  card.after(d);
}

function wordsToLearn(b) {
  const items = b.stats.unknown.slice(0, 100).map(w => ({ key: w.key, word: w.word, reading: w.reading, meaning: w.meaning, kanji: w.kanji, rank: w.rank, sentence: w.sentence, surface: w.surface, status: w.status, count: w.count }));
  browser.storage.local.set({ pendingBulk: { source: b.title, items } }).then(() => browser.tabs.create({ url: browser.runtime.getURL('pages/bulk.html') }));
}

async function removeBook(b) {
  if (!confirm(`Remove “${b.title}” from your library?`)) return;
  books = books.filter(x => x.id !== b.id);
  await save();
  await JA.dict.idbSet('bookdata:' + b.id, null);
  if (b.photo) await JA.dict.idbSet('photopages:' + b.id, null);
  showLibrary();
}

async function addFiles(files) {
  for (const f of files) await addBook(await f.arrayBuffer(), f.name);
}

/** Articles sent from Firefox or the iPhone bookmarklet arrive as small books. */
let inboxBusy = false;
async function checkInbox() {
  if (inboxBusy) return;
  inboxBusy = true;
  try {
    const items = await bg('inboxTake');
    for (const it of items || []) {
      const a = it.item || it;
      if (!a.text || !/[\u3040-\u30ff\u4e00-\u9fff]/.test(a.text)) continue;
      await addBook(JA.epub.fromText(a.title || 'Article', a.text, a.url || ''), a.title || 'Article', { article: a.url || true });
    }
  } catch (e) { /* not linked or offline */ }
  inboxBusy = false;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !current) checkInbox(); });

async function addBook(buf, name, extra = {}) {
  const msg = document.getElementById('msg') || document.createElement('div');
  {
    const f = { name };
    say(msg, `Opening ${f.name}…`);
    try {
      if (await JA.manga.isComic(buf, name)) { await addManga(buf, name, extra, msg); return; }
      const book = await JA.epub.open(buf);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const meta = {
        id, title: book.meta.title, author: book.meta.author, vertical: book.meta.vertical, added: Date.now(),
        chapters: book.spine.map(s => ({ href: s.href, title: s.title })), cover: await coverThumb(book), pos: { ch: 0, frac: 0 }, ...extra,
      };
      await JA.dict.idbSet('bookdata:' + id, buf);
      books.push(meta);
      await save();
      say(msg, `Added “${meta.title}”.`, 'ok');
      if (!extra.quiet) showLibrary();
      analyze(id, book);
    } catch (e) { say(msg, `${f.name}: ${e.message}`, 'bad'); }
  }
}

async function addManga(buf, name, extra, msg) {
  const m = await JA.manga.open(buf);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const first = m.chapters[0].pages[0];
  const meta = {
    id, manga: true, title: name.replace(/\.(cbz|zip)$/i, ''), author: `${m.chapters.reduce((n, c) => n + c.pages.length, 0)} pages`, added: Date.now(),
    chapters: m.chapters.map(c => ({ title: c.title, pages: c.pages.length })), cover: await thumb(new Blob([m.data.get(first)], { type: m.mime(first) })), pos: { ch: 0, frac: 0 }, ...extra,
  };
  await JA.dict.idbSet('bookdata:' + id, buf);
  books.push(meta);
  await save();
  say(msg, `Added “${meta.title}” (${meta.chapters.length} chapter${meta.chapters.length === 1 ? '' : 's'}).`, 'ok');
  if (!extra.quiet) showLibrary();
}
async function thumb(blob) {
  try {
    const url = URL.createObjectURL(blob);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas');
    const scale = 276 / img.height;
    c.width = Math.round(img.width * scale); c.height = 276;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    return c.toDataURL('image/jpeg', 0.85);
  } catch { return null; }
}

async function coverThumb(book) {
  if (!book.meta.cover) return null;
  try {
    const url = URL.createObjectURL(new Blob([book.files.get(book.meta.cover)], { type: book.mime(book.meta.cover) || 'image/jpeg' }));
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas');
    const scale = 276 / img.height;
    c.width = Math.round(img.width * scale); c.height = 276;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    return c.toDataURL('image/jpeg', 0.85);
  } catch { return null; }
}

async function loadBook(id) {
  const buf = await JA.dict.idbGet('bookdata:' + id);
  if (!buf) throw new Error('Book file missing. Remove it and add it again.');
  const meta = metaOf(id);
  if (meta && meta.manga) {
    const m = await JA.manga.open(buf);
    // the shape the reading view expects: a spine of chapters
    m.spine = m.chapters.map(c => ({ title: c.title, href: c.title }));
    return m;
  }
  return JA.epub.open(buf);
}

/** Whole-book coverage, computed by the background with your Anki words. */
async function analyze(id, book) {
  const b = metaOf(id);
  if (!b) return;
  b.analyzing = true;
  const el = document.getElementById('an-' + id);
  if (el) el.textContent = 'Checking coverage… (a long novel takes a few seconds)';
  try {
    let chapters;
    if (b.manga) {
      // manga: only the chapters read so far (OCR'd) have text
      const ocr = (await JA.dict.idbGet('ocr:' + id)) || {};
      chapters = b.chapters.map((c, i) => ({ title: c.title, text: Object.entries(ocr).filter(([k]) => k.startsWith(i + ':')).sort((x, y) => x[0].localeCompare(y[0], undefined, { numeric: true })).map(([, bl]) => bl.map(x => x.text).join('\n')).join('\n') }));
      if (!chapters.some(c => c.text)) { b.analyzing = false; if (el) el.textContent = 'Open a chapter first — its pages are read with OCR, then coverage can be checked.'; return; }
    } else {
      book = book || await loadBook(id);
      chapters = book.spine.map(s => ({ title: s.title, text: JA.epub.chapterText(book, s.href) }));
    }
    b.stats = await bg('analyzeBook', { chapters, source: b.title });
    b.statsAt = Date.now();
  } catch (e) {
    if (el) say(el, 'Coverage check failed: ' + e.message, 'bad');
  }
  b.analyzing = false;
  await save();
  if (!current) showLibrary();
}

// ---------------- reading ----------------
async function openBook(id, ch) {
  const meta = metaOf(id);
  if (!current || current.meta.id !== id) {
    blobCache.forEach(u => URL.revokeObjectURL(u));
    blobCache = new Map();
    current = { meta, book: await loadBook(id), ch: 0 };
    meta.opened = Date.now();
  }
  const chapter = ch === null ? (meta.pos && meta.pos.ch) || 0 : ch;
  renderReader(chapter, ch === null && meta.pos ? meta.pos.frac : 0);
}

function renderReader(ch, frac = 0) {
  if (current.meta.manga) { renderManga(ch, frac); return; }
  const { meta, book } = current;
  ch = Math.max(0, Math.min(book.spine.length - 1, ch));
  current.ch = ch;
  document.body.className = 'reading';
  if (window.__jar) window.__jar.clearPage();
  const vertical = meta.verticalPref !== undefined ? meta.verticalPref : meta.vertical;
  const fs = meta.fontSize || 21;
  const go = n => { location.hash = `book=${meta.id}&ch=${n}`; };
  const chSel = h('select', { onchange: e => go(+e.target.value) }, book.spine.map((s, i) => h('option', { value: String(i), selected: i === ch }, s.title)));
  const hlOn = meta.highlight !== false;
  const bar = h('div', { class: 'bar' },
    h('button', { class: 'btn g', onclick: () => { location.hash = ''; } }, '← Books'),
    h('span', { class: 't', title: meta.title }, meta.title), chSel,
    h('button', { class: 'btn g', disabled: ch === 0, onclick: () => go(ch - 1) }, '‹'),
    h('button', { class: 'btn g', disabled: ch >= book.spine.length - 1, onclick: () => go(ch + 1) }, '›'),
    h('span', { class: 'sp' }),
    meta.photo ? h('button', { class: 'btn', title: 'Photograph the next page', onclick: () => pickPhotos(meta.id) }, 'Add page') : null,
    meta.photo ? h('button', { class: 'btn g', title: 'Correct the text of this page', onclick: () => editPhotoPage(meta, ch) }, 'Edit') : null,
    h('button', { class: 'btn g', title: 'Smaller text', onclick: () => setFont(-1) }, 'A−'),
    h('button', { class: 'btn g', title: 'Larger text', onclick: () => setFont(1) }, 'A+'),
    h('button', { class: 'btn g', title: 'Vertical / horizontal text', onclick: () => { meta.verticalPref = !vertical; save(); renderReader(ch, currentFrac()); } }, vertical ? '横' : '縦'),
    h('button', { class: 'btn' + (hlOn ? '' : ' g'), onclick: () => { meta.highlight = !hlOn; save(); renderReader(ch, currentFrac()); } }, hlOn ? 'Highlighting on' : 'Highlighting off'));
  const text = h('div', { id: 'text', style: { '--fs': fs + 'px' } });
  text.style.setProperty('--fs', fs + 'px');
  text.append(JA.epub.renderChapter(book, book.spine[ch].href, document, blobCache));
  const endnav = h('div', { class: 'endnav' },
    ch > 0 ? h('button', { class: 'btn g', onclick: () => go(ch - 1) }, '‹ Previous') : null,
    ch < book.spine.length - 1 ? h('button', { class: 'btn', onclick: () => go(ch + 1) }, 'Next chapter ›') : h('span', { class: 'hint' }, 'The end.'));
  text.append(endnav);
  const page = h('div', { id: 'page', class: vertical ? 'vertical' : '' }, text);
  app.replaceChildren(bar, page);

  // internal links between chapters
  text.addEventListener('click', e => {
    const a = e.target.closest('a[data-book-href]');
    if (!a || e.target.closest('.jar-w') && (e.altKey || e.ctrlKey)) return;
    e.preventDefault();
    const [file, anchor] = a.dataset.bookHref.split('#');
    const idx = book.spine.findIndex(s => s.href === file);
    if (idx >= 0 && idx !== ch) go(idx);
    else if (anchor) { const t = text.querySelector(`[id="${CSS.escape(anchor)}"]`); if (t) t.scrollIntoView(); }
  });
  // mouse wheel scrolls sideways in vertical mode
  if (vertical) page.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { page.scrollLeft -= e.deltaY; e.preventDefault(); } }, { passive: false });
  let t = null;
  page.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => { meta.pos = { ch, frac: currentFrac() }; save(); }, 400); });
  requestAnimationFrame(() => {
    setFrac(frac);
    meta.pos = { ch, frac };
    save();
    if (hlOn && window.__jar) window.__jar.parsePage(text);
  });
}

function currentFrac() {
  const p = document.getElementById('page');
  if (!p) return 0;
  if (p.classList.contains('vertical')) { const max = p.scrollWidth - p.clientWidth; return max > 0 ? Math.abs(p.scrollLeft) / max : 0; }
  const max = p.scrollHeight - p.clientHeight; return max > 0 ? p.scrollTop / max : 0;
}
function setFrac(f) {
  const p = document.getElementById('page');
  if (!p || !f) return;
  if (p.classList.contains('vertical')) p.scrollLeft = -f * (p.scrollWidth - p.clientWidth);
  else p.scrollTop = f * (p.scrollHeight - p.clientHeight);
}
function setFont(d) {
  const m = current.meta;
  m.fontSize = Math.max(14, Math.min(36, (m.fontSize || 21) + d * 2));
  document.getElementById('text').style.setProperty('--fs', m.fontSize + 'px');
  save();
}

// ---------------- manga: page images with OCR text on top ----------------
let ocrRun = 0;
function renderManga(ch, frac = 0) {
  const { meta, book } = current;
  ch = Math.max(0, Math.min(book.chapters.length - 1, ch));
  current.ch = ch;
  document.body.className = 'reading manga';
  if (window.__jar) window.__jar.clearPage();
  const go = n => { location.hash = `book=${meta.id}&ch=${n}`; };
  const chap = book.chapters[ch];
  const showText = meta.ocrText !== false;
  const status = h('span', { class: 'hint', id: 'ocrStatus' });
  const bar = h('div', { class: 'bar' },
    h('button', { class: 'btn g', onclick: () => { location.hash = ''; } }, '← Books'),
    h('span', { class: 't', title: meta.title }, meta.title),
    book.chapters.length > 1 ? h('select', { onchange: e => go(+e.target.value) }, book.chapters.map((c, i) => h('option', { value: String(i), selected: i === ch }, c.title))) : null,
    h('button', { class: 'btn g', disabled: ch === 0, onclick: () => go(ch - 1) }, '‹'),
    h('button', { class: 'btn g', disabled: ch >= book.chapters.length - 1, onclick: () => go(ch + 1) }, '›'),
    h('span', { class: 'sp' }), status,
    h('button', { class: 'btn' + (showText ? '' : ' g'), title: 'Show the OCR text over the bubbles', onclick: () => { meta.ocrText = !showText; save(); document.getElementById('page').classList.toggle('notext', showText); renderManga(ch, currentFrac()); } }, showText ? 'Text: on' : 'Text: off'),
    h('button', { class: 'btn g', title: 'Read this chapter again with OCR', onclick: () => runOcr(ch, true) }, 'Re-scan'));
  const pages = h('div', { id: 'mpages' }, chap.pages.map((name, i) => {
    let url = blobCache.get(name);
    if (!url) { url = URL.createObjectURL(new Blob([book.data.get(name)], { type: book.mime(name) })); blobCache.set(name, url); }
    return h('div', { class: 'mpage', dataset: { key: `${ch}:${i}`, name } }, h('img', { src: url, alt: `Page ${i + 1}`, loading: i < 3 ? 'eager' : 'lazy' }), h('div', { class: 'mtext' }));
  }));
  const endnav = h('div', { class: 'endnav' },
    ch > 0 ? h('button', { class: 'btn g', onclick: () => go(ch - 1) }, '‹ Previous') : null,
    ch < book.chapters.length - 1 ? h('button', { class: 'btn', onclick: () => go(ch + 1) }, 'Next chapter ›') : h('span', { class: 'hint' }, 'The end.'));
  const page = h('div', { id: 'page', class: showText ? 'mangaview' : 'mangaview notext' }, pages, endnav);
  app.replaceChildren(bar, page);
  let t = null;
  page.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => { meta.pos = { ch, frac: currentFrac() }; save(); }, 400); });
  requestAnimationFrame(() => { setFrac(frac); meta.pos = { ch, frac }; save(); });
  runOcr(ch, false);
}

/** OCR every page of the open chapter (cached per book), two pages at a time, and lay the text over the bubbles. */
async function runOcr(ch, force) {
  const run = ++ocrRun;
  const { meta, book } = current;
  const status = () => document.getElementById('ocrStatus');
  const say2 = t => { const s = status(); if (s) s.textContent = t; };
  const cache = (await JA.dict.idbGet('ocr:' + meta.id)) || {};
  const els = [...document.querySelectorAll('.mpage')];
  for (const el of els) if (!force && cache[el.dataset.key]) placeBlocks(el, cache[el.dataset.key]);
  const todo = els.filter(el => force || !cache[el.dataset.key]);
  if (!todo.length) { say2(''); highlight(); return; }
  let st; try { st = await bg('getState'); } catch { st = { settings: {} }; }
  if (!st.settings.aiKey) { say2('Add an Anthropic API key in Settings to read the text (OCR).'); return; }
  let done = 0, failed = 0;
  say2(`Reading pages… 0/${todo.length}`);
  const next = async () => {
    while (todo.length && run === ocrRun) {
      const el = todo.shift();
      try {
        const img = await JA.manga.pageForOcr(new Blob([book.data.get(el.dataset.name)], { type: book.mime(el.dataset.name) }));
        const blocks = await bg('ocrPage', { image: img.data });
        cache[el.dataset.key] = blocks;
        if (run === ocrRun) placeBlocks(el, blocks);
      } catch (e) { failed++; el.dataset.err = e.message; }
      done++;
      if (run === ocrRun) say2(`Reading pages… ${done}/${done + todo.length}${failed ? ` (${failed} failed)` : ''}`);
    }
  };
  await Promise.all([next(), next()]);
  await JA.dict.idbSet('ocr:' + meta.id, cache);
  if (run !== ocrRun) return;
  say2(failed ? `${failed} page${failed === 1 ? '' : 's'} could not be read: ${[...document.querySelectorAll('.mpage[data-err]')].map(x => x.dataset.err)[0]}` : '');
  highlight();
  if (!meta.stats || force) analyze(meta.id);
}
function placeBlocks(el, blocks) {
  const layer = el.querySelector('.mtext');
  layer.replaceChildren(...blocks.map(b => {
    const [x0, y0, x1, y1] = b.box;
    const w = Math.max(2, x1 - x0) / 10, hh = Math.max(2, y1 - y0) / 10;
    const n = [...b.text].length || 1;
    const box = h('div', { class: 'mbox' + (b.vertical ? ' v' : ''), style: { left: x0 / 10 + '%', top: y0 / 10 + '%', width: w + '%', height: hh + '%' } }, h('p', null, b.text));
    // text size that roughly fills the box (in % of the page width, applied once the image size is known)
    box.dataset.fit = String(b.vertical ? Math.min(w / Math.ceil(n / Math.max(1, Math.floor(hh / (w / 1.2)))), w) : Math.min(hh, Math.sqrt((w * hh) / n) * 0.95));
    return box;
  }));
  fitText(el);
}
function fitText(el) {
  const W = el.clientWidth || el.querySelector('img').clientWidth;
  for (const b of el.querySelectorAll('.mbox')) b.style.fontSize = Math.max(9, Math.min(28, (+b.dataset.fit / 100) * W * 0.92)) + 'px';
}
window.addEventListener('resize', () => document.querySelectorAll('.mpage').forEach(fitText));
let hlTimer = 0;
function highlight() {
  clearTimeout(hlTimer);
  hlTimer = setTimeout(() => { const p = document.getElementById('mpages'); if (p && window.__jar && current && current.meta.highlight !== false) { window.__jar.clearPage(); window.__jar.parsePage(p); } }, 200);
}

// cards made while reading name the book and chapter
window.__jarSource = el => {
  if (!current) return document.title;
  const pg = el && el.closest ? el.closest('.mpage') : null;
  return `${current.meta.title} — ${current.book.spine[current.ch].title}${pg ? ' p.' + (+pg.dataset.key.split(':')[1] + 1) : ''}`;
};
// seen words are counted once per chapter per day
window.__jarSeenKey = () => (current ? `book:${current.meta.id}:${current.ch}` : location.href);

init();
