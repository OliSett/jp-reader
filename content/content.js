/* Content script: colours Japanese words by what you know in Anki, shows a word popup
 * and a side panel with coverage and bulk card adding. */
(() => {
  if (window.__jarLoaded) return;
  window.__jarLoaded = true;
  const TOP = window === window.top; // the script also runs inside embedded video players (iframes)

  const ST = ['unknown', 'new', 'learning', 'known', 'known'];
  const ST_LABEL = ['Not in Anki', 'In Anki (new)', 'Learning', 'Known', 'Marked known'];
  const JP = /[぀-ヿ㐀-䶿一-鿿豈-﫿々]/;
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'RT', 'RP', 'SVG', 'CODE', 'PRE', 'IFRAME', 'CANVAS', 'TEMPLATE']);
  const BLOCK = 'p,div,li,td,th,h1,h2,h3,h4,h5,h6,article,section,blockquote,dd,dt,figcaption,body';

  /** Safe DOM builder: text is inserted as text, never parsed as HTML. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (['checked', 'disabled', 'type', 'title'].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }

  let settings = null;
  let active = false;
  let observer = null;
  const words = new Map();   // key -> {w, r, g, st, count, el, sel}
  const spans = new Map();   // key -> Set<span>
  let ui = null;

  const send = (msg) => browser.runtime.sendMessage(msg).then(res => {
    if (!res) throw new Error('No response from the extension');
    if (!res.ok) throw new Error(res.error);
    return res.r;
  });

  // highlights the AI said were not real words, per sentence: Map(sentence -> Set(surface))
  let aiIgnore = new Map();
  function setIgnore(list) {
    aiIgnore = new Map();
    for (const [sent, surf] of list || []) { if (!aiIgnore.has(sent)) aiIgnore.set(sent, new Set()); aiIgnore.get(sent).add(surf); }
  }
  // the real words the AI found instead: [sentence, text, key, info]
  let aiAdd = [];
  async function loadSettings() {
    const { settings: s, aiIgnore: ig, aiAdd: ad } = await browser.storage.local.get(['settings', 'aiIgnore', 'aiAdd']);
    setIgnore(ig);
    aiAdd = ad || [];
    settings = Object.assign({ colors: {}, watchPage: true, showKnown: false, autoParse: [], targetDeck: 'Japanese' }, s || {});
    applyStyle();
  }

  // ---------- page styling ----------
  function applyStyle() {
    let st = document.getElementById('jar-style');
    if (!st) { st = document.createElement('style'); st.id = 'jar-style'; (document.head || document.documentElement).appendChild(st); }
    const c = Object.assign({ unknown: '#e5484d', new: '#3e8ef7', learning: '#f5a524', known: '#2fb26b', seen: '#9b6dff' }, settings.colors);
    st.textContent = `
      .jar-w{cursor:pointer;border-radius:2px;transition:background .15s}
      .jar-w:hover{background:rgba(127,127,127,.18)}
      .jar-unknown{text-decoration:underline 2px ${c.unknown};text-underline-offset:3px;background:${c.unknown}14}
      .jar-new{text-decoration:underline 2px ${c.new};text-underline-offset:3px}
      .jar-learning{text-decoration:underline dotted 2px ${c.learning};text-underline-offset:3px}
      .jar-known{${settings.showKnown ? `text-decoration:underline 1px ${c.known}88;text-underline-offset:3px` : ''}}
      .jar-unknown.jar-hot{text-decoration-thickness:3px;background:${c.unknown}22}
      .jar-unknown.jar-seen{text-decoration:underline dashed 2px ${c.seen};text-underline-offset:3px;background:${c.seen}1c}
      .jar-sel{outline:2px solid ${c.new};outline-offset:1px;background:${c.new}22}
      .jar-off .jar-w{text-decoration:none!important;background:none!important;outline:0!important}`;
  }

  // ---------- text collection ----------
  function textNodes(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!n.nodeValue || !JP.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
        for (let p = n.parentElement; p; p = p.parentElement) {
          if (SKIP_TAGS.has(p.tagName) || p.isContentEditable || p.classList.contains('jar-w') || p.id === 'jar-host' || p.hasAttribute('data-jar-own')) return NodeFilter.FILTER_REJECT;
          if (p === root) break;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n; while ((n = walker.nextNode())) out.push(n);
    return out;
  }

  // Inline tags never break a word: 大<rt>だい</rt>丈<rt>じょう</rt>夫 or 食<rt>た</rt>べる are read as one text.
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BIG', 'CITE', 'DATA', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD', 'LABEL', 'MARK', 'NOBR',
    'Q', 'RB', 'RTC', 'RUBY', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR']);
  function blockOf(n) {
    let p = n.parentElement;
    while (p && p !== document.body && INLINE.has(p.tagName)) p = p.parentElement;
    return p || document.body;
  }

  /** Group text nodes by paragraph and rebuild each paragraph's text (without furigana). */
  function segments(nodes) {
    const groups = new Map();
    for (const n of nodes) {
      const b = blockOf(n);
      if (!groups.has(b)) groups.set(b, new Set());
      groups.get(b).add(n);
    }
    const segs = [];
    for (const [block, set] of groups) {
      let text = '';
      const parts = [];
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(x) {
          if (x.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
          if (x.tagName === 'BR') return NodeFilter.FILTER_ACCEPT;
          if (SKIP_TAGS.has(x.tagName) || x.id === 'jar-host') return NodeFilter.FILTER_REJECT;
          if (!INLINE.has(x.tagName)) return NodeFilter.FILTER_REJECT; // nested paragraph: its own segment
          return NodeFilter.FILTER_SKIP;
        },
      });
      let x;
      while ((x = walker.nextNode())) {
        if (x.nodeType === 1) { text += '\n'; continue; }
        if (set.has(x)) parts.push({ node: x, start: text.length, end: text.length + x.nodeValue.length });
        text += x.nodeValue;
      }
      if (parts.length) segs.push({ text, parts });
    }
    return segs;
  }

  // 漢字（かんじ） / 漢字(かんじ): kanji, maybe okurigana, then kana in brackets. Speaker labels like
  // （オリバー）こんにちは or (Oliver) Hello! have no kanji right before the bracket, so they're left alone.
  const PAREN = /([\u3400-\u9fff\u3005\u3006\u30f6]+[\u3041-\u3096]*)[（(]([\u3041-\u3096\u30a1-\u30fa\u30fc]{1,16})[）)]/g;
  /** Turn readings in brackets into furigana. Returns the node list with replaced text nodes swapped in. */
  async function parenFurigana(nodes) {
    if (settings.parenFurigana === false) return nodes;
    const hits = [];
    for (const n of nodes) {
      if (!n.isConnected || !/[（(]/.test(n.nodeValue) || (n.parentElement && n.parentElement.closest('ruby'))) continue;
      PAREN.lastIndex = 0;
      let m;
      while ((m = PAREN.exec(n.nodeValue))) hits.push({ n, i: m.index, len: m[0].length, run: m[1], rd: m[2] });
    }
    if (!hits.length) return nodes;
    let fit;
    try { fit = await send({ type: 'furiganaFit', pairs: hits.map(x => [x.run, x.rd]) }); } catch { return nodes; }
    const byNode = new Map();
    hits.forEach((x, i) => { if (fit[i] && fit[i].n > 0) { if (!byNode.has(x.n)) byNode.set(x.n, []); byNode.get(x.n).push({ ...x, ...fit[i] }); } });
    if (!byNode.size) return nodes;
    const out = [];
    for (const n of nodes) {
      const list = byNode.get(n);
      if (!list || !n.isConnected) { out.push(n); continue; }
      const text = n.nodeValue, frag = document.createDocumentFragment();
      let pos = 0;
      const addText = t => { if (t) { const tn = document.createTextNode(t); frag.appendChild(tn); out.push(tn); } };
      for (const x of list) {
        const okuri = (x.run.match(/[\u3041-\u3096]+$/) || [''])[0];
        const kanjiEnd = x.i + x.run.length - okuri.length;
        addText(text.slice(pos, kanjiEnd - x.n));
        const rb = document.createElement('ruby');
        rb.dataset.jarFuri = '1';
        const kt = document.createTextNode(text.slice(kanjiEnd - x.n, kanjiEnd));
        rb.appendChild(kt); out.push(kt);
        const rt = document.createElement('rt'); rt.textContent = x.r; rb.appendChild(rt);
        frag.appendChild(rb);
        addText(okuri);
        pos = x.i + x.len; // the bracket and its reading are gone
      }
      addText(text.slice(pos));
      n.replaceWith(frag);
    }
    return out;
  }

  let tokenSeq = 0;
  async function processNodes(nodes, opts = {}) {
    nodes = await parenFurigana(nodes.filter(n => n.isConnected));
    const segs = segments(nodes.filter(n => n.isConnected));
    let i = 0;
    while (i < segs.length) {
      // batches of about 20k characters
      const batch = [];
      let size = 0;
      while (i < segs.length && (size < 20000 || !batch.length)) { batch.push(segs[i]); size += segs[i].text.length; i++; }
      const { results, words: info } = await send({ type: 'tokenize', texts: batch.map(sg => sg.text) });
      for (const [k, v] of Object.entries(info)) if (!words.has(k)) words.set(k, { ...v, count: 0, el: null, sel: false });
      batch.forEach((sg, j) => {
        let toks = results[j];
        if (aiIgnore.size) {
          // the AI said these weren't words in this sentence: leave them unhighlighted
          for (const [sent, surfs] of aiIgnore) {
            const at = sg.text.indexOf(sent);
            if (at < 0) continue;
            toks = toks.filter(([a, b]) => !(a >= at && b <= at + sent.length && surfs.has(sg.text.slice(a, b))));
          }
        }
        for (const [sent, text, key, info] of aiAdd) {
          // ...and highlight the word that is really written there instead
          const at = sg.text.indexOf(sent);
          if (at < 0) continue;
          const a = sg.text.indexOf(text, at);
          if (a < 0 || a + text.length > at + sent.length) continue;
          const b = a + text.length;
          if (!words.has(key)) words.set(key, { ...info, count: 0, el: null, sel: false });
          toks = toks.filter(([x, y]) => y <= a || x >= b).concat([[a, b, key]]).sort((p, q) => p[0] - q[0]);
        }
        const tids = toks.map(() => ++tokenSeq);
        for (const part of sg.parts) {
          if (!part.node.isConnected) continue;
          const pieces = [];
          toks.forEach(([s, e, key], ti) => {
            if (e <= part.start || s >= part.end) return;
            pieces.push([Math.max(s, part.start) - part.start, Math.min(e, part.end) - part.start, key, s >= part.start, (s < part.start || e > part.end) ? tids[ti] : 0]);
          });
          wrap(part.node, pieces, opts.noCount);
        }
      });
      renderPanel();
      if (!opts.noCount) { bankNewSentences(); reportSeen(); }
    }
  }

  /** pieces: [start, end, key, isFirstPieceOfWord] within this text node */
  function wrap(node, pieces, noCount) {
    if (!pieces.length || !node.parentNode) return;
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const [s, e, key, head, tid] of pieces) {
      if (s > pos) frag.appendChild(document.createTextNode(text.slice(pos, s)));
      const w = words.get(key);
      const sp = document.createElement('span');
      sp.className = 'jar-w jar-' + ST[w.st] + (w.sel ? ' jar-sel' : '') + (isHot(w) ? ' jar-hot' : '') + (w.seen ? ' jar-seen' : '');
      sp.dataset.k = key;
      if (tid) sp.dataset.t = tid;
      sp.textContent = text.slice(s, e);
      frag.appendChild(sp);
      if (head && !noCount) { w.count++; if (!w.el) w.el = sp; }
      if (!spans.has(key)) spans.set(key, new Set());
      spans.get(key).add(sp);
      pos = e;
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    node.parentNode.replaceChild(frag, node);
  }

  // ---------- seen words ----------
  /** Which piece of media this is, for counting each seen word once per media per day. */
  const seenSource = () => { try { if (window.__jarSeenKey) return window.__jarSeenKey(); } catch { /* fall through */ } return location.href.split('#')[0]; };
  let seenTimer = null;
  function reportSeen() {
    clearTimeout(seenTimer);
    seenTimer = setTimeout(async () => {
      const counts = {};
      for (const [k, w] of words) if (w.seen && w.st === 0 && w.count > 0) counts[k] = w.count;
      if (!Object.keys(counts).length) return;
      try { const r = await send({ type: 'seenReport', source: seenSource(), counts }); for (const [k, n] of Object.entries(r)) { const w = words.get(k); if (w) w.sc = n; } } catch { /* ignore */ }
    }, 600);
  }
  async function setSeen(key, on) {
    const w = words.get(key);
    if (!w || (on && (w.seen || w.st !== 0))) return;
    if (!on && !w.seen) return;
    try {
      const r = await send({ type: 'markSeen', key, on, source: seenSource(), count: w.count });
      w.seen = r.seen; w.sc = r.sc;
      for (const sp of spans.get(key) || []) sp.classList.toggle('jar-seen', w.seen);
      if (tipKey === key && ui) {
        const p = ui.tip.querySelector('.seenp');
        if (p) { if (w.seen) p.replaceWith(seenPill(w)); else p.remove(); }
        else if (w.seen) { const anchor = ui.tip.querySelector('.fqp') || ui.tip.querySelector('.pill'); if (anchor) anchor.after(seenPill(w)); }
      }
      renderPanel();
    } catch { /* ignore */ }
  }
  const seenPill = w => h('span', { class: 'pill seenp', title: 'You looked this word up before. Counted every time it appears in what you read or watch, until you add it to Anki.' }, `Seen ${w.sc || 1}× in the last 30 days`);

  /** Where a card came from: the page, or what the hosting page (video player, reader) says. */
  function sourceFor(el) {
    if (window.__jarSource) { try { return window.__jarSource(el); } catch { /* fall through */ } }
    return `${document.title} — ${location.href}`;
  }

  const isHot = w => w.f && w.f <= (settings.freqStar || 10000) && w.st === 0;
  const fmtRank = f => (f ? `#${f.toLocaleString()}` : '');

  /** Remember the sentence each not-yet-known word appeared in, so later cards can use it. */
  const banked = new Set();
  let bankTimer = null;
  function bankNewSentences() {
    clearTimeout(bankTimer);
    bankTimer = setTimeout(() => {
      const items = [];
      for (const [k, w] of words) {
        if (banked.has(k) || !w.el || w.st >= 3 || banked.size >= 400) continue;
        banked.add(k);
        const sentence = sentenceFor(w.el);
        if (sentence && sentence.length >= 4) items.push({ key: k, sentence, surface: fullSurface(w.el), source: sourceFor(w.el) });
      }
      if (items.length) send({ type: 'bankSentences', items }).catch(() => {});
    }, 1500);
  }

  async function parsePage(root = document.body) {
    if (!settings) await loadSettings();
    active = true;
    document.documentElement.classList.remove('jar-off');
    buildUI();
    ui.status.textContent = 'Parsing…';
    try {
      await processNodes(textNodes(root));
      ui.status.textContent = '';
    } catch (e) { ui.status.textContent = e.message; }
    if (settings.watchPage && !observer) {
      let pending = new Set(), timer = null;
      observer = new MutationObserver(muts => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType === 3) { if (n.parentElement && !n.parentElement.closest('.jar-w,#jar-host,[data-jar-own]')) pending.add(n); }
          else if (n.nodeType === 1 && !n.closest('#jar-host,[data-jar-own]') && !n.classList.contains('jar-w')) textNodes(n).forEach(t => pending.add(t));
        }
        if (pending.size && !timer) timer = setTimeout(() => {
          const list = [...pending].filter(t => t.isConnected && !(t.parentElement && t.parentElement.closest('.jar-w')));
          pending = new Set(); timer = null;
          processNodes(list).catch(() => {});
        }, 400);
      });
      observer.observe(root, { childList: true, subtree: true, characterData: false });
    }
  }

  function clearPage() {
    active = false;
    if (observer) { observer.disconnect(); observer = null; }
    for (const set of spans.values()) for (const sp of set) {
      if (sp.isConnected) sp.replaceWith(document.createTextNode(sp.textContent));
    }
    document.body.normalize();
    spans.clear(); words.clear();
    hideTip();
    if (ui) { ui.host.remove(); ui = null; }
  }

  // ---------- statuses ----------
  function setStatus(key, st) {
    const w = words.get(key); if (!w) return;
    w.st = st;
    for (const sp of spans.get(key) || []) {
      sp.classList.remove('jar-unknown', 'jar-new', 'jar-learning', 'jar-known');
      sp.classList.add('jar-' + ST[st]);
      sp.classList.toggle('jar-hot', isHot(w));
    }
  }
  async function refreshStatuses() {
    if (!words.size) return;
    const map = await send({ type: 'statuses', keys: [...words.keys()] });
    for (const [k, st] of Object.entries(map)) setStatus(k, st);
    hideTip();
    renderPanel();
    if (window.__jarAfterStatus) window.__jarAfterStatus();
  }
  function toggleSelect(key, on) {
    const w = words.get(key); if (!w) return;
    w.sel = on === undefined ? !w.sel : on;
    for (const sp of spans.get(key) || []) sp.classList.toggle('jar-sel', w.sel);
  }

  /** Visible text of a paragraph without furigana (<rt>/<rp>). */
  function blockText(block) {
    let t = '';
    const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: x => (x.nodeType === 1 ? (x.tagName === 'RT' || x.tagName === 'RP' || x.tagName === 'SCRIPT' || x.tagName === 'STYLE' || x.id === 'jar-host' ? NodeFilter.FILTER_REJECT : (x.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)) : NodeFilter.FILTER_ACCEPT),
    });
    let x;
    while ((x = w.nextNode())) t += x.nodeType === 1 ? '\n' : x.nodeValue;
    return t;
  }

  /** Readable text of a page section: paragraphs on their own lines, no furigana, no scripts. */
  function blockTextDeep(root) {
    let t = '';
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: x => (x.nodeType === 1
        ? (/^(RT|RP|SCRIPT|STYLE|NOSCRIPT|NAV|FOOTER|BUTTON|SVG)$/.test(x.tagName) || x.id === 'jar-host' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
        : NodeFilter.FILTER_ACCEPT),
    });
    let x;
    while ((x = w.nextNode())) {
      if (x.nodeType === 3) t += x.nodeValue;
      else if (!INLINE.has(x.tagName)) t += '\n';
    }
    return t.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  function sentenceFor(el) {
    if (!el) return '';
    const block = blockOf(el.firstChild || el);
    const text = blockText(block).replace(/[ \t\u3000]+/g, ' ');
    const surface = fullSurface(el);
    const parts = text.match(/[^。！？!?\n]+[。！？!?」』]*/g) || [text];
    const hit = parts.find(p => p.includes(surface)) || parts.find(p => p.includes(el.textContent)) || text;
    return hit.trim().slice(0, 220);
  }


  async function addToAnki(keys) {
    const items = keys.map(k => {
      const w = words.get(k);
      return { key: k, word: w.w, reading: w.r, meaning: w.g, kanji: w.k, sentence: sentenceFor(w.el), surface: w.el ? fullSurface(w.el) : w.w, source: sourceFor(w.el) };
    });
    ui.status.textContent = `Adding ${items.length}…`;
    try {
      const r = await send({ type: 'addCards', items });
      keys.forEach(k => toggleSelect(k, false));
      await refreshStatuses();
      ui.status.textContent = (r.queued ? `Sent ${r.added} card${r.added === 1 ? '' : 's'} to Anki (added when Firefox next syncs)` : `Added ${r.added} card${r.added === 1 ? '' : 's'}`)
        + (r.noSentence ? ` (${r.noSentence} without a sentence, tagged needs-sentence)` : '') + (r.failed.length ? ` · ${r.failed.length} skipped (${[...new Set(r.failed.map(f => f.reason))].join(', ')})` : '');
    } catch (e) { ui.status.textContent = e.message; }
  }
  async function markKnown(keys) {
    await send({ type: 'markKnown', keys, on: true });
    keys.forEach(k => toggleSelect(k, false));
    await refreshStatuses();
  }

  // ---------- UI (shadow DOM) ----------
  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}
    .panel{position:fixed;right:14px;bottom:14px;width:320px;max-height:70vh;display:flex;flex-direction:column;background:#1d1f23;color:#eee;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.35);font-size:13px;z-index:2147483647;overflow:hidden}
    .panel.min .body{display:none}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#26292f;cursor:pointer}
    .hd b{font-size:15px}.hd .sp{flex:1}
    .x{background:none;border:0;color:#aaa;font-size:16px;cursor:pointer;padding:0 4px}
    .body{padding:10px 12px;overflow:auto;display:flex;flex-direction:column;gap:8px}
    .bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:#333}
    .bar i{display:block;height:100%}
    .nums{display:flex;justify-content:space-between;color:#bbb;font-size:12px}
    .fqline{color:#aaa;font-size:12px}
    .fqline:empty{display:none}
    .big{font-size:26px;font-weight:700}
    .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
    button.b{background:#3e8ef7;color:#fff;border:0;border-radius:7px;padding:6px 10px;font-size:12px;cursor:pointer}
    button.g{background:#3a3e46}
    button.b:disabled{opacity:.5;cursor:default}
    .list{display:flex;flex-direction:column;gap:2px;max-height:38vh;overflow:auto;border-top:1px solid #333;padding-top:6px}
    .it{display:grid;grid-template-columns:18px 1fr auto;gap:6px;align-items:start;padding:4px 2px;border-radius:6px;cursor:pointer}
    .it:hover{background:#2a2d33}
    .w{font-size:15px}.r{color:#aaa;font-size:11px;margin-left:4px}.m{color:#bbb;font-size:11px;grid-column:2/4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .c{color:#888;font-size:11px}
    .status{color:#9fd3a0;font-size:12px;min-height:14px}
    .tabs{display:flex;gap:4px}.tabs button{flex:1}
    .tabs .on{background:#3e8ef7}
    @media (max-width:600px){
      .panel{left:8px;right:8px;width:auto;bottom:8px;max-height:55vh;font-size:14px}
      .it{padding:7px 2px}
      button.b{padding:8px 12px;font-size:13px}
    }
    .tip{position:fixed;z-index:2147483647;width:min(280px,calc(100vw - 16px));background:#1d1f23;color:#eee;border-radius:10px;padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:13px;display:none}
    .tip .ai{margin:6px 0;padding:6px 8px;border-radius:8px;background:rgba(120,140,255,.14);white-space:normal;line-height:1.45}.tip .ai-l{font-size:10px;font-weight:700;letter-spacing:.08em;background:#6c7cff;color:#fff;border-radius:4px;padding:1px 5px;margin-right:2px}.tip .ai-n{color:#aab;font-size:12px;margin-top:3px}
    .tip .w{font-size:22px}.tip .r{font-size:13px}.tip .m{white-space:normal;font-size:13px;color:#ddd;margin:6px 0}
    .pill{display:inline-block;font-size:11px;border-radius:9px;padding:1px 8px;margin-top:4px}
    .s0{background:#e5484d33;color:#ff9b9e}.s1{background:#3e8ef733;color:#9cc4ff}.s2{background:#f5a52433;color:#ffd38a}.s3,.s4{background:#2fb26b33;color:#8fe0b2}
    input[type=checkbox]{margin:3px 0 0}
    .kh{color:#9aa3ad;font-size:12px;margin-top:2px}.star{color:#f5c542}.fq{color:#7d8590;margin-left:4px}.fqp{background:#ffffff14;color:#cfd3da;margin-left:6px}.sn{color:#b9a3ff}.seenp{background:#9b6dff2e;color:#d6c6ff;margin-left:6px}
  `;

  function buildUI() {
    if (ui) return;
    if (!settings) { settings = { colors: {}, targetDeck: 'Japanese' }; loadSettings().then(renderPanel).catch(() => {}); }
    const host = document.createElement('div');
    host.id = 'jar-host';
    const root = host.attachShadow({ mode: 'open' });
    const tab = (f, label, on) => h('button', { class: 'b g' + (on ? ' on' : ''), dataset: { f } }, label);
    root.append(
      h('style', null, CSS),
      h('div', { class: 'panel' },
        h('div', { class: 'hd' }, h('b', null, '読'), h('span', null, 'Reader'), h('span', { class: 'sp' }), h('span', { class: 'cov' }),
          h('button', { class: 'x', title: 'Stop and remove highlights' }, '✕')),
        h('div', { class: 'body' },
          h('div', null, h('span', { class: 'big pct' }, '–'), ' ', h('span', { class: 'lbl' }, 'of words on this page are known')),
          h('div', { class: 'bar' }),
          h('div', { class: 'nums' }),
          h('div', { class: 'fqline', title: 'Frequency rank: 1 is the most common word. Typical is the median of the different words on this page.' }),
          h('div', { class: 'tabs' }, tab(0, 'Not in Anki', true), tab(2, 'Learning'), tab(1, 'New')),
          h('div', { class: 'row' }, h('button', { class: 'b g all' }, 'Select all'), h('button', { class: 'b g none' }, 'None'), h('span', { class: 'sp' }),
            h('button', { class: 'b g sort', title: 'Sort the list' }, 'Sort: on page')),
          h('div', { class: 'list' }),
          h('div', { class: 'row' }, h('button', { class: 'b add', disabled: true }, 'Add to Anki'), h('button', { class: 'b g known', disabled: true }, 'Mark known')),
          h('div', { class: 'c deck' }),
          h('div', { class: 'status' }))),
      h('div', { class: 'tip' }));
    document.documentElement.appendChild(host);
    const $ = s => root.querySelector(s);
    ui = { host, root, $, status: $('.status'), list: $('.list'), tip: $('.tip'), filter: 0, sort: 'page' };
    if (innerWidth <= 600) $('.panel').classList.add('min');
    if (!TOP) $('.panel').style.display = 'none'; // inside an embedded player only the word popup is used
    // phone showing a site's desktop layout: scale the popup and panel back to a readable size
    if (matchMedia('(pointer: coarse)').matches && innerWidth > screen.width * 1.2) host.style.zoom = String(innerWidth / screen.width);
    placeHost();
    $('.hd').addEventListener('click', e => { if (!e.target.classList.contains('x')) $('.panel').classList.toggle('min'); });
    $('.x').addEventListener('click', clearPage);
    root.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
      ui.filter = +b.dataset.f;
      root.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
      renderPanel();
    }));
    $('.all').addEventListener('click', () => { listKeys().forEach(k => toggleSelect(k, true)); renderPanel(); });
    $('.none').addEventListener('click', () => { [...words.keys()].forEach(k => toggleSelect(k, false)); renderPanel(); });
    $('.sort').addEventListener('click', () => {
      ui.sort = ui.sort === 'freq' ? 'page' : 'freq';
      $('.sort').textContent = ui.sort === 'freq' ? 'Sort: most common' : 'Sort: on page';
      renderPanel();
    });
    $('.add').addEventListener('click', () => addToAnki(selectedKeys()));
    $('.known').addEventListener('click', () => markKnown(selectedKeys()));
    ui.tip.addEventListener('mouseleave', hideTip);
  }

  const byFreq = (a, b) => (a[1].f || 1e9) - (b[1].f || 1e9) || b[1].count - a[1].count;
  const listKeys = () => [...words.entries()].filter(([, w]) => (ui.filter === 0 ? w.st === 0 : w.st === ui.filter) && w.count > 0)
    .sort(ui.sort === 'freq' ? byFreq : (a, b) => b[1].count - a[1].count).map(([k]) => k);
  const selectedKeys = () => [...words.entries()].filter(([, w]) => w.sel).map(([k]) => k);

  let renderQueued = false;
  function renderPanel() {
    if (!ui || renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (!ui) return;
      const tot = [0, 0, 0, 0];
      for (const w of words.values()) tot[Math.min(w.st, 3)] += w.count;
      const all = tot.reduce((a, b) => a + b, 0) || 1;
      const known = tot[3] + (settings.countLearning !== false ? tot[2] : 0);
      ui.$('.pct').textContent = Math.round((known / all) * 100) + '%';
      ui.$('.cov').textContent = Math.round((known / all) * 100) + '%';
      const c = Object.assign({ unknown: '#e5484d', new: '#3e8ef7', learning: '#f5a524', known: '#2fb26b' }, settings.colors);
      ui.$('.bar').replaceChildren(...[[tot[3], c.known], [tot[2], c.learning], [tot[1], c.new], [tot[0], c.unknown]].map(([n, col]) => h('i', { style: { width: (n / all) * 100 + '%', background: col } })));
      const uniq = [0, 0, 0, 0];
      for (const w of words.values()) if (w.count) uniq[Math.min(w.st, 3)]++;
      ui.$('.nums').replaceChildren(h('span', null, `${uniq[3]} known`), h('span', null, `${uniq[2]} learning`), h('span', null, `${uniq[1]} new`), h('span', null, `${uniq[0]} not in Anki`));
      const ft = freqText(freqStats());
      ui.$('.fqline').textContent = ft ? ft[0].toUpperCase() + ft.slice(1) : '';
      const keys = listKeys();
      ui.list.replaceChildren();
      for (const k of keys.slice(0, 300)) {
        const w = words.get(k);
        const it = h('label', { class: 'it' },
          h('input', { type: 'checkbox', checked: w.sel, onchange: e => { toggleSelect(k, e.target.checked); renderButtons(); } }),
          h('div', null, isHot(w) ? h('span', { class: 'star', title: 'Very common word' }, '★ ') : null, h('span', { class: 'w' }, w.w), h('span', { class: 'r' }, w.r)),
          h('span', { class: 'c' }, `×${w.count}`, w.f ? h('span', { class: 'fq' }, ' ' + fmtRank(w.f)) : null, w.seen && w.st === 0 ? h('span', { class: 'sn', title: 'Seen in the last 30 days' }, ` · seen ${w.sc || 1}×`) : null),
          h('div', { class: 'm' }, w.g || (w.u ? '(not in dictionary)' : '')));
        it.addEventListener('mouseenter', () => { if (w.el) w.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
        ui.list.appendChild(it);
      }
      if (!keys.length) ui.list.replaceChildren(h('div', { class: 'c' }, 'Nothing here.'));
      ui.$('.deck').textContent = `Cards go to “${settings.targetDeck || 'Japanese'}”`;
      renderButtons();
    });
  }
  function renderButtons() {
    const n = selectedKeys().length;
    ui.$('.add').disabled = !n; ui.$('.known').disabled = !n;
    ui.$('.add').textContent = n ? `Add ${n} to Anki` : 'Add to Anki';
  }

  // ---------- word popup ----------
  let tipKey = null, tipTimer = null;
  function showTip(sp, opts = {}) {
    const key = sp.dataset.k, w = words.get(key);
    if (!w || !ui) return;
    tipKey = key;
    const t = ui.tip;
    // show the word as it is written on the page; kanji spelling only as a hint
    const surf = fullSurface(sp);
    const kanaHere = /^[\u3040-\u30ff\u30fc]+$/.test(surf) && /[\u3400-\u9fff]/.test(w.w);
    const head = kanaHere ? surf : w.w;
    const hint = kanaHere ? `Usually written ${w.w}` : (w.k ? `Usually written ${w.k}` : '');
    t.replaceChildren(...[
      h('div', null, h('span', { class: 'w' }, head), kanaHere ? null : h('span', { class: 'r' }, w.r)),
      hint ? h('div', { class: 'kh' }, hint) : null,
      h('div', { class: 'm' }, w.g || (w.u ? 'Not in the dictionary.' : 'No dictionary loaded — import JMdict in Settings for meanings.')),
      h('span', { class: 'pill s' + w.st }, ST_LABEL[w.st]),
      w.f ? h('span', { class: 'pill fqp', title: 'Rank in your frequency list (1 = most common)' }, `${isHot(w) ? '★ ' : ''}Frequency ${fmtRank(w.f)}`) : null,
      w.seen && w.st === 0 ? seenPill(w) : null,
      h('div', { class: 'row', style: { marginTop: '8px' } },
        h('button', { class: 'b a', onclick: () => { addToAnki([key]); hideTip(); } }, '＋ Anki'),
        h('button', { class: 'b g k', onclick: () => { markKnown([key]); hideTip(); } }, 'Known'),
        h('button', { class: 'b g s', onclick: () => { toggleSelect(key); renderPanel(); hideTip(); } }, w.sel ? 'Unselect' : 'Select'),
        w.seen && w.st === 0 ? h('button', { class: 'b g', title: 'Stop marking this word as seen', onclick: () => { setSeen(key, false); hideTip(); } }, 'Not seen') : null)].filter(Boolean));
    const place = () => {
      const r = sp.getBoundingClientRect();
      t.style.display = 'block';
      const top = r.bottom + 6 + t.offsetHeight > innerHeight ? r.top - t.offsetHeight - 6 : r.bottom + 6;
      t.style.top = Math.max(4, top) + 'px';
      t.style.left = Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, r.left)) + 'px';
    };
    place();
    if (settings && settings.aiKey && settings.aiHover !== false) aiForTip(sp, w, surf, place);
    // looked up on purpose (key held) or rested on for a moment: it's a word you've now seen
    clearTimeout(seenMarkTimer);
    if (settings.trackSeen !== false && w.st === 0 && !w.seen) seenMarkTimer = setTimeout(() => { if (tipKey === key) setSeen(key, true); }, opts.now ? 0 : 700);
  }
  let seenMarkTimer = null;

  /** Ask the AI what the word means in this sentence; if it isn't a word here, remove the highlight. */
  async function aiForTip(sp, w, surf, place) {
    const t = ui.tip, key = sp.dataset.k;
    const box = h('div', { class: 'ai' }, h('span', { class: 'ai-l' }, 'AI'), ' Reading the sentence…');
    t.insertBefore(box, t.querySelector('.pill'));
    place();
    const sentence = sentenceFor(sp);
    let r;
    try { r = await send({ type: 'aiExplain', word: w.w, reading: w.r, surface: surf, sentence, gloss: w.g }); }
    catch (e) { if (box.isConnected) { box.replaceChildren(h('span', { class: 'ai-l' }, 'AI'), ' ' + e.message); place(); } return; }
    const still = tipKey === key && box.isConnected;
    if (!r.valid && (await browser.storage.local.get('aiKeep:' + sentence + '\u0000' + surf))['aiKeep:' + sentence + '\u0000' + surf]) r = { ...r, valid: true, word: w.w, reading: w.r, meaning: r.meaning || w.g, note: '' };
    if (r.valid) {
      if (!still) return;
      box.replaceChildren(h('span', { class: 'ai-l' }, 'AI'), ' ',
        h('b', null, r.word + (r.reading && r.reading !== r.word ? `（${r.reading}）` : '')), ': ' + r.meaning,
        ...(r.note ? [h('div', { class: 'ai-n' }, r.note)] : []));
      place();
      return;
    }
    // not a word here: unhighlight it in this sentence, and remember that for next time
    const block = (sp.parentElement && sp.parentElement.closest(BLOCK)) || document.body;
    const where = textOffset(block, sp);
    unhighlight(sp);
    const ig = ((await browser.storage.local.get('aiIgnore')).aiIgnore || []).filter(x => !(x[0] === sentence && x[1] === surf));
    ig.push([sentence, surf]);
    const save = { aiIgnore: ig.slice(-3000) };
    setIgnore(ig);
    // the word really written there: highlight it if it isn't in Anki yet
    const act = r.actual;
    let marked = false;
    if (act && !act.inAnki) {
      marked = markText(block, act.text, where, act.key, act.info);
      aiAdd = aiAdd.filter(x => !(x[0] === sentence && x[1] === act.text)).concat([[sentence, act.text, act.key, act.info]]).slice(-3000);
      save.aiAdd = aiAdd;
    }
    await browser.storage.local.set(save);
    if (still) {
      const undo = h('button', { class: 'b g', style: { marginTop: '8px' }, title: 'The AI was wrong: keep the original highlight here' }, 'Keep 「' + surf + '」');
      undo.onclick = async () => {
        const st = await browser.storage.local.get(['aiIgnore', 'aiAdd']);
        const ig2 = (st.aiIgnore || []).filter(x => !(x[0] === sentence && x[1] === surf));
        aiAdd = (st.aiAdd || []).filter(x => !(x[0] === sentence && act && x[1] === act.text));
        setIgnore(ig2);
        await browser.storage.local.set({ aiIgnore: ig2, aiAdd, ['aiKeep:' + sentence + '\u0000' + surf]: 1 });
        // highlight this sentence again the normal way
        for (const x of [...block.querySelectorAll('.jar-w')]) unhighlight(x, true);
        block.normalize();
        await processNodes(textNodes(block), { noCount: true });
        hideTip();
      };
      t.replaceChildren(h('div', { class: 'ai' }, h('span', { class: 'ai-l' }, 'AI'),
        ` 「${surf}」 isn't a word in this sentence` + (r.partOf ? ` — it's part of 「${r.partOf}」.` : '.')
        + (marked ? ` Highlighted 「${act.text}」 instead${act.info.g ? ' (' + act.info.g + ')' : ''}.` : act && act.inAnki ? ` 「${act.text}」 is already in Anki.` : ' Highlight removed.')), undo);
      place();
      setTimeout(() => { if (tipKey === key && !ui.tip.matches(':hover')) hideTip(); }, 6000);
    }
  }

  /** Text nodes of a block (not our own UI), with their offsets in the block's text. */
  function blockTexts(block) {
    const out = []; let pos = 0;
    const tw = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement && n.parentElement.closest('rt,script,style,#jar-host') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    let n;
    while ((n = tw.nextNode())) { out.push({ node: n, start: pos, end: pos + n.nodeValue.length }); pos += n.nodeValue.length; }
    return out;
  }
  function textOffset(block, el) {
    const first = el.firstChild;
    const hit = blockTexts(block).find(x => x.node === first);
    return hit ? hit.start : -1;
  }
  /** Highlight `text` in the block, at the occurrence nearest `near`, as word `key`. */
  function markText(block, text, near, key, info) {
    let all = blockTexts(block).map(x => x.node.nodeValue).join('');
    let a = -1, best = Infinity;
    for (let i = all.indexOf(text); i >= 0; i = all.indexOf(text, i + 1)) {
      const d = near < 0 ? 0 : (near >= i && near < i + text.length ? 0 : Math.abs(i - near));
      if (d < best) { best = d; a = i; }
    }
    if (a < 0) return false;
    const b = a + text.length;
    // anything else highlighted inside that word goes
    for (const x of blockTexts(block)) {
      if (x.end <= a || x.start >= b) continue;
      const w = x.node.parentElement && x.node.parentElement.closest('.jar-w');
      if (w && block.contains(w)) unhighlight(w, true);
    }
    if (!words.has(key)) words.set(key, { ...info, count: 0, el: null, sel: false });
    const tid = ++tokenSeq;
    for (const x of blockTexts(block)) {
      if (x.end <= a || x.start >= b) continue;
      const head = x.start <= a;
      wrap(x.node, [[Math.max(a, x.start) - x.start, Math.min(b, x.end) - x.start, key, head, (x.start > a || x.end < b) ? tid : 0]]);
    }
    renderPanel();
    return true;
  }
  function unhighlight(sp, quiet) {
    const tid = sp.dataset.t;
    const scope = (sp.parentElement && sp.parentElement.closest(BLOCK)) || document;
    const list = tid ? [...scope.querySelectorAll(`.jar-w[data-t="${tid}"]`)] : [sp];
    const w = words.get(sp.dataset.k);
    for (const x of list) {
      const set = spans.get(x.dataset.k);
      if (set) set.delete(x);
      if (w && w.el === x) { w.el = set && set.size ? [...set][0] : null; }
      x.replaceWith(document.createTextNode(x.textContent));
    }
    if (w) { w.count = Math.max(0, w.count - 1); if (!w.count) { w.sel = false; } }
    if (!quiet) renderPanel();
  }
  /** Text of the whole word when it is split over several pieces (e.g. per-kanji furigana). */
  function fullSurface(sp) {
    const tid = sp.dataset.t;
    if (!tid) return sp.textContent;
    const scope = (sp.parentElement && sp.parentElement.closest(BLOCK)) || document;
    return [...scope.querySelectorAll(`.jar-w[data-t="${tid}"]`)].map(x => x.textContent).join('');
  }

  function hideTip() { if (ui) ui.tip.style.display = 'none'; tipKey = null; }

  // ---------- hover / hold-a-key lookup ----------
  const keyHeld = e => { const k = settings && settings.lookupKey; return k === 'Shift' ? e.shiftKey : k === 'Alt' ? e.altKey : k === 'Control' ? e.ctrlKey : false; };
  let mouseX = -1, mouseY = -1;
  document.addEventListener('mousemove', e => {
    mouseX = e.clientX; mouseY = e.clientY;
    if (!keyHeld(e)) return;
    const sp = e.target.closest && e.target.closest('.jar-w');
    if (sp && sp.dataset.k !== tipKey) { clearTimeout(tipTimer); showTip(sp, { now: true }); }
  }, { passive: true });
  document.addEventListener('keydown', e => {
    if (!settings || !settings.lookupKey || e.key !== settings.lookupKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const el = mouseX >= 0 && document.elementFromPoint(mouseX, mouseY);
    const sp = el && el.closest && el.closest('.jar-w');
    if (sp) { clearTimeout(tipTimer); showTip(sp, { now: true }); }
  });
  document.addEventListener('mouseover', e => {
    const sp = e.target.closest && e.target.closest('.jar-w');
    clearTimeout(tipTimer);
    if (!sp) return;
    if (keyHeld(e)) showTip(sp, { now: true });
    else if (!settings || settings.hoverPopup !== false) tipTimer = setTimeout(() => showTip(sp), 250);
  });
  document.addEventListener('mouseout', e => {
    const sp = e.target.closest && e.target.closest('.jar-w');
    if (sp) { clearTimeout(tipTimer); tipTimer = setTimeout(() => { if (ui && !ui.tip.matches(':hover')) hideTip(); }, 350); }
  });
  const touchOnly = window.matchMedia && window.matchMedia('(hover: none)').matches;
  document.addEventListener('click', e => {
    if (!touchOnly || !ui) return;
    const sp = e.target.closest && e.target.closest('.jar-w');
    if (sp) {
      if (sp.closest('a')) e.preventDefault();
      clearTimeout(tipTimer);
      showTip(sp);
    } else if (!e.composedPath().includes(ui.host)) hideTip();
  });
  document.addEventListener('click', e => {
    const sp = e.target.closest && e.target.closest('.jar-w');
    if (sp && (e.altKey || e.ctrlKey || e.metaKey)) { e.preventDefault(); toggleSelect(sp.dataset.k); renderPanel(); }
  }, true);

  // ---------- messages ----------
  browser.runtime.onMessage.addListener(msg => {
    if (!TOP && /^jar-(toggle|parse|clear|is-active|page-text)$/.test(msg.type)) return undefined;
    if (msg.type === 'jar-toggle') { active ? clearPage() : parsePage(); return Promise.resolve({ active: !active }); }
    if (msg.type === 'jar-parse') { if (!active) parsePage(); return Promise.resolve({ active: true }); }
    if (msg.type === 'jar-clear') { clearPage(); return Promise.resolve({ active: false }); }
    if (msg.type === 'jar-is-active') return Promise.resolve({ active });
    if (msg.type === 'jar-page-text') {
      const root = document.querySelector('article, main, [role=main]') || document.body;
      return Promise.resolve({ title: document.title, url: location.href, text: blockTextDeep(root) });
    }
    if (msg.type === 'jar-statuses-changed') { if (active || words.size) refreshStatuses().catch(() => {}); }
    if (msg.type === 'jar-settings-changed') { loadSettings().then(() => { renderPanel(); window.dispatchEvent(new Event('jar-settings')); }); }
    return undefined;
  });

  // auto-parse on listed sites
  loadSettings().then(() => {
    if (TOP && (settings.autoParse || []).some(p => p && location.href.includes(p))) parsePage();
  }).catch(() => {});

  // in fullscreen only the fullscreen element is drawn: keep the word popup inside it
  function placeHost() {
    if (!ui) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME' ? fs : document.documentElement;
    if (ui.host.parentNode !== parent) parent.appendChild(ui.host);
  }
  document.addEventListener('fullscreenchange', placeHost);

  /**
   * Is this subtitle line i+1? Exactly one word you don't know, and that word is not in Anki yet
   * and within the frequency range set in Settings (i+1 words: rank from / up to).
   */
  /** How common the words here are: median frequency rank of the different words, and of the ones you don't know. */
  function freqStats(root) {
    let list;
    if (root) {
      const cnt = new Map();
      for (const sp of root.querySelectorAll('.jar-w')) cnt.set(sp.dataset.k, (cnt.get(sp.dataset.k) || 0) + 1);
      list = [...cnt].map(([k, n]) => { const w = words.get(k); return w ? { w, n } : null; }).filter(Boolean);
    } else list = [...words.values()].filter(w => w.count > 0).map(w => ({ w, n: w.count }));
    const all = [], unk = [];
    for (const { w } of list) {
      if (!(w.f > 0)) continue;
      all.push(w.f);
      if (!(w.st >= 3 || (w.st === 2 && settings.countLearning !== false))) unk.push(w.f);
    }
    const q = (a, p) => (a.length ? a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
    return { median: q(all, 0.5), unknownMedian: q(unk, 0.5), p90: q(all, 0.9), rated: all.length };
  }
  const freqText = f => (f && f.median ? `typical word ${fmtRank(f.median)}${f.unknownMedian ? ` · typical unknown ${fmtRank(f.unknownMedian)}` : ''}` : '');

  function lineStats(el) {
    let tot = 0, known = 0, unknown = 0, target = null;
    const seen = new Set();
    for (const sp of el.querySelectorAll('.jar-w')) {
      if (sp.dataset.t) { if (seen.has(sp.dataset.t)) continue; seen.add(sp.dataset.t); }
      const w = words.get(sp.dataset.k);
      if (!w) continue;
      tot++;
      if (w.st >= 2) known++; else { unknown++; target = w; }
    }
    const lo = +settings.i1MinRank || 0, hi = +settings.i1MaxRank || 0;
    const inRange = t => !lo && !hi ? true : t.f > 0 && t.f >= lo && (!hi || t.f <= hi);
    const i1 = unknown === 1 && target.st === 0 && inRange(target);
    return { tot, known, unknown, i1, target: i1 ? target : null };
  }

  /** New words (not in Anki, not known) in an element, ready to become cards with that element's text as the sentence. */
  function itemsIn(el) {
    const out = [], seen = new Set();
    const sentence = blockText(el).replace(/[ \t\u3000]+/g, ' ').trim().slice(0, 220);
    for (const sp of el.querySelectorAll('.jar-w')) {
      if (sp.dataset.t) { if (seen.has('t' + sp.dataset.t)) continue; seen.add('t' + sp.dataset.t); }
      const k = sp.dataset.k, w = words.get(k);
      if (!w || w.st !== 0 || seen.has(k)) continue;
      seen.add(k);
      out.push({ key: k, word: w.w, reading: w.r, meaning: w.g, kanji: w.k, sentence, surface: fullSurface(sp), source: sourceFor(sp), f: w.f });
    }
    return out;
  }
  async function addItems(items) {
    const r = await send({ type: 'addCards', items });
    await refreshStatuses();
    return r;
  }

  window.__jar = {
    lineStats,
    freqStats,
    freqText,
    itemsIn,
    addItems,
    reloadSettings: () => loadSettings().then(() => { renderPanel(); window.dispatchEvent(new Event('jar-settings')); }),
    parsePage, clearPage, words, spans, refreshStatuses, processNodes, buildUI, hideTip, renderPanel, send, h, TOP,
    ui: () => ui, panelOffset: px => { if (ui) ui.$('.panel').style.right = (14 + px) + 'px'; },
  };
})();
