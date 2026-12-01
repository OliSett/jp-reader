/* Background: owns the word engine (dictionary, Anki knowledge, frequency, sentence bank),
 * the Jiten scanner, and syncing shared state with the Claude connector through Anki. */
(() => {
  const E = new JA.Engine();
  const S = {
    settings: null,
    engine: E,
    words: [],
    lastSync: null,
    ankiOk: false,
    ankiError: '',
    syncing: false,
    syncProgress: 0,
    syncPromise: null,
    sharedAt: null,
    phone: { at: null, error: '', busy: false, pending: 0, fromPhone: 0 },
    scan: { running: false, done: 0, total: 0, message: '', at: null, error: '' },
    scanned: [],
    ready: null,
  };
  JA.bg = S;
  const store = browser.storage.local;
  S.dataReady = Promise.resolve();
  // last background state, readable by the extension pages even when the background can't answer
  function status(stage, error) { store.set({ bgStatus: { stage, error: error || '', at: Date.now() } }).catch(() => {}); }
  JA.bgStatus = (m) => status(m);
  // phone app ('web') and the Safari/iPhone extension ('safari'): no Anki, words come from Firefox via sync
  const WEB = JA.platform === 'web' || JA.platform === 'safari';

  async function init() {
    S.settings = await JA.loadSettings();
    configure();
    if (JA.platform !== 'safari') {
      try { const c = await JA.dict.idbGet('jmdict'); if (c) E.dict.load(c); } catch (e) { console.warn('dictionary load failed', e); }
      try { const f = await JA.dict.idbGet('freq'); if (f) E.freq.load(f); } catch (e) { console.warn('frequency load failed', e); }
    }
    const saved = await store.get(['ankiWords', 'lastSync', 'manualKnown', 'jitenScan', 'sentenceBank']);
    S.words = saved.ankiWords || [];
    S.lastSync = saved.lastSync || null;
    E.bank = saved.sentenceBank || {};
    if (saved.jitenScan) { S.scanned = saved.jitenScan.items || []; S.scan.at = saved.jitenScan.at; }
    E.know.build(S.words, saved.manualKnown || []);
    const ph = await store.get('phoneSync');
    if (ph.phoneSync) S.phone = { ...S.phone, ...ph.phoneSync, busy: false };
    if (JA.platform === 'safari') {
      // iPhone: the word data ships inside the app; load it without holding up settings/sync messages
      S.dataReady = JA.safariData.ensure(E).then(() => status('ready'), e => { S.dataError = e.message; status('data error', e.message); });
    }
    if (!WEB) await loadPitch();
    refreshAnki().catch(() => {}); // silent; Anki may be closed
    setInterval(() => phoneSync().catch(() => {}), WEB ? 2 * 60e3 : 5 * 60e3);
    if (JA.platform === 'safari' && browser.alarms) {
      // Safari may stop the background page between uses: an alarm wakes it to sync
      browser.alarms.create('jp-sync', { periodInMinutes: 5 });
      browser.alarms.onAlarm.addListener(a => { if (a.name === 'jp-sync') phoneSync().catch(() => {}); });
    }
  }

  function configure() {
    if (JA.anki) JA.anki.configure({ url: S.settings.ankiUrl, key: S.settings.ankiKey });
    JA.jiten.configure({ key: S.settings.jitenKey });
    JA.sync.configure({ syncKey: S.settings.syncKey });
  }

  // ---------- AI: what a word means in this sentence (and whether it's a word at all) ----------
  const AI_SYSTEM = `You help a learner reading Japanese. A tool cut a piece of text out of a sentence as one word and guessed its dictionary entry.
Your job is only to check where the cut starts and ends. Decide whether the highlighted text, exactly as cut, is one complete word in this sentence.
VALID (valid = true) — this is by far the most common case:
- any complete word, in any inflected form (食べた, 行かなかった, 美しく, 静かに)
- particles, auxiliaries and endings cut on their own (は, が, ます, です, ない, た, て, よね, っけ)
- words written in kana or katakana, onomatopoeia, interjections, and names cut whole
- a complete word whose dictionary guess is the wrong entry or wrong sense (e.g. ます guessed as 鱒): the cut is fine, so answer valid and give the right word and meaning yourself
NOT VALID only when you are sure the boundary is wrong:
- the cut is only part of a longer word or name (和 inside the name 和真, 一歳 inside 二一歳)
- the cut joins pieces of two different words (よカ in よカズマ)
If you are unsure, answer valid. When not valid, actual_text must be the real word as it is written in the sentence and must overlap the highlighted text.
Answer with the word_check tool.`;
  const aiCache = new Map();
  /**
   * One call to Claude that must answer through a tool, so the reply is always well-formed JSON
   * (asking for "JSON only" in text sometimes came back cut off or wrapped in prose).
   * Retries once on overload / rate limits / network trouble.
   */
  async function claudeTool({ system, content, tool, maxTokens = 1024, model }) {
    const s = S.settings;
    if (!s.aiKey) throw new Error('Add an Anthropic API key in Settings to use the AI features.');
    const body = JSON.stringify({
      model: model || s.aiModel || 'claude-haiku-5-5', max_tokens: maxTokens, system,
      tools: [tool], tool_choice: { type: 'tool', name: tool.name },
      messages: [{ role: 'user', content }],
    });
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      let res;
      try {
        res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': s.aiKey.trim(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body,
        });
      } catch (e) { lastErr = new Error('Could not reach the AI (network).'); await new Promise(r => setTimeout(r, 800 * (attempt + 1))); continue; }
      if (res.ok) {
        const j = await res.json();
        const use = (j.content || []).find(c => c.type === 'tool_use');
        if (use && use.input) return use.input;
        lastErr = new Error('The AI gave no answer — try again.');
        continue;
      }
      let msg = ''; try { msg = (await res.json()).error.message; } catch { /* not json */ }
      if (res.status === 401) throw new Error('The Anthropic API key was not accepted — check it in Settings.');
      if (res.status === 404 || res.status === 400) throw new Error(`AI request failed (${res.status}) ${msg}`.trim());
      lastErr = new Error(`AI request failed (${res.status}) ${msg}`.trim());
      await new Promise(r => setTimeout(r, 1200 * (attempt + 1))); // 429 / 5xx / overloaded: wait and retry
    }
    throw lastErr;
  }

  const AI_TOOL = {
    name: 'word_check',
    description: 'Report whether the highlighted text is a real word in the sentence, and what it means there.',
    input_schema: {
      type: 'object',
      properties: {
        boundary: { type: 'string', description: 'one short line: what complete word is written at this spot, and whether the cut matches its boundaries' },
        valid: { type: 'boolean', description: 'true if the highlighted text, exactly as cut, is one complete word here (inflected forms, particles and auxiliaries count; a wrong dictionary guess does NOT make it invalid)' },
        word: { type: 'string', description: 'dictionary form' },
        reading: { type: 'string', description: 'reading in hiragana' },
        meaning: { type: 'string', description: 'short English meaning as used in this sentence, max 12 words' },
        note: { type: 'string', description: 'optional nuance or grammar note, max 15 words' },
        part_of: { type: 'string', description: 'if not valid: the real word or name it belongs to' },
        actual_text: { type: 'string', description: 'if not valid: that real word exactly as written in the sentence (a substring that contains or overlaps the highlighted text)' },
        actual_word: { type: 'string', description: 'if not valid: its dictionary form' },
        actual_reading: { type: 'string', description: 'if not valid: its reading in hiragana' },
        actual_meaning: { type: 'string', description: "if not valid: its meaning here (for a name: 'name (Kazuma)')" },
      },
      required: ['valid', 'word', 'meaning'],
    },
  };

  async function aiExplain({ word, reading, surface, sentence, gloss }) {
    const ck = sentence + '\u0000' + surface;
    if (aiCache.has(ck)) return aiCache.get(ck);
    const r = await claudeTool({
      system: AI_SYSTEM, tool: AI_TOOL, maxTokens: 600,
      content: `Sentence: ${sentence}\nHighlighted text: ${surface}\nDictionary guess: ${word}${reading ? `（${reading}）` : ''} — ${String(gloss || '').slice(0, 200)}`,
    });
    const out = { valid: r.valid !== false, word: r.word || word, reading: r.reading || '', meaning: r.meaning || '', note: r.note || '', partOf: r.part_of || '' };
    const at = String(r.actual_text || '').trim();
    // Only take the highlight away when the AI names a different word that really sits on top of this one in the sentence.
    // "Not valid" without that proof is usually the model reacting to a wrong dictionary guess, so the word stays.
    if (!out.valid) {
      const overlaps = at && at !== surface && sentence.includes(at) && overlapIn(sentence, surface, at);
      if (overlaps) out.actual = aiActualWord(at, r);
      else {
        out.valid = true;
        if (!r.meaning || r.word === r.part_of) { out.word = word; out.meaning = r.meaning || gloss || ''; }
      }
    }
    aiCache.set(ck, out);
    if (aiCache.size > 1000) aiCache.delete(aiCache.keys().next().value);
    return out;
  }

  /** Do `a` and `b` overlap somewhere in the sentence (each at one of its occurrences)? */
  function overlapIn(sentence, a, b) {
    for (let i = sentence.indexOf(a); i >= 0; i = sentence.indexOf(a, i + 1))
      for (let j = sentence.indexOf(b); j >= 0; j = sentence.indexOf(b, j + 1))
        if (i < j + b.length && j < i + a.length) return true;
    return false;
  }

  // ---------- seen words: hovered words not in Anki yet, counted in everything you read and watch ----------
  const SEEN = { data: null, src: null, timer: null };
  const dayNo = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 864e5);
  async function seenLoad() {
    if (!SEEN.data) {
      const r = await browser.storage.local.get(['seenWords', 'seenSrc']);
      SEEN.data = r.seenWords || {};
      SEEN.src = r.seenSrc || { day: dayNo(), m: {} };
    }
    if (SEEN.src.day !== dayNo()) SEEN.src = { day: dayNo(), m: {} };
  }
  function seenSave() {
    clearTimeout(SEEN.timer);
    SEEN.timer = setTimeout(() => browser.storage.local.set({ seenWords: SEEN.data, seenSrc: SEEN.src }).catch(() => {}), 250);
  }
  /** Times seen in the last 30 days (today included). */
  function seen30(e) {
    if (!e) return 0;
    const from = dayNo() - 29;
    let n = 0;
    for (const [d, c] of Object.entries(e.d)) if (+d >= from) n += c;
    return n;
  }
  function seenAdd(key, source, total) {
    const e = SEEN.data[key];
    if (!e || !(total > 0)) return;
    const id = source + '\u0000' + key;
    const prev = SEEN.src.m[id] || 0;
    if (total <= prev) return;
    SEEN.src.m[id] = total;
    const d = dayNo();
    e.d[d] = (e.d[d] || 0) + (total - prev);
    for (const x of Object.keys(e.d)) if (+x < d - 60) delete e.d[x];
  }
  async function markSeen({ key, source, count, on = true }) {
    await seenLoad();
    if (!on) { delete SEEN.data[key]; seenSave(); return { seen: false, sc: 0 }; }
    if (!SEEN.data[key]) SEEN.data[key] = { t: Date.now(), d: {} };
    seenAdd(key, source || '', Math.max(1, count || 1));
    seenSave();
    return { seen: true, sc: seen30(SEEN.data[key]) };
  }
  /** A page / subtitles / chapter reports how often each word appears in it; seen words not in Anki get counted (once per source per day). */
  async function seenReport({ source, counts }) {
    await seenLoad();
    const out = {};
    for (const [k, n] of Object.entries(counts || {})) {
      if (!SEEN.data[k] || statusForKey(k) !== 0) continue;
      seenAdd(k, source || '', n);
      out[k] = seen30(SEEN.data[k]);
    }
    seenSave();
    return out;
  }
  async function tokenizeSeen(texts) {
    await seenLoad();
    const r = E.tokenizeTexts(texts);
    for (const [k, w] of Object.entries(r.words)) if (SEEN.data[k]) { w.seen = true; w.sc = seen30(SEEN.data[k]); }
    return r;
  }

  // ---------- manga OCR: Claude reads the page image ----------
  const OCR_TOOL = {
    name: 'page_text',
    description: 'All Japanese text on a manga page, one entry per speech bubble / caption / text block, in reading order.',
    input_schema: {
      type: 'object',
      properties: {
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'the text exactly as written (kanji, kana, punctuation); the lines of one bubble joined without spaces' },
              box: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: '[left, top, right, bottom] of the block on the page, each 0-1000 (x from the left edge, y from the top edge)' },
              vertical: { type: 'boolean', description: 'true if the text is written top-to-bottom' },
            },
            required: ['text', 'box'],
          },
        },
      },
      required: ['blocks'],
    },
  };
  const OCR_SYSTEM = `You transcribe Japanese manga pages for a learner. Read every speech bubble, thought bubble, caption and narration box, and any sign or note that is meaningful text.
Copy the text exactly as printed, including kanji and small kana; keep furigana out (use the main text). Ignore sound effects drawn as artwork unless they are plain lettering in a bubble.
List the blocks in reading order (right to left, top to bottom). Give each block's position as a box in 0-1000 page coordinates. Answer with the page_text tool.`;
  const BOOK_SYSTEM = `You transcribe a photo of printed Japanese text for a learner: usually a page or two of a book, sometimes a magazine, a handout or a sign.
Copy the main text exactly as printed, including kanji, small kana and punctuation. Leave out furigana (the small reading kana beside kanji), page numbers and running headers.
Japanese books are usually vertical: read the columns from right to left, and if two pages are visible, the right page comes first. Ignore text from a neighbouring page that is cut off at the edge of the photo.
Make each paragraph one block, in reading order; join the lines inside a paragraph without adding spaces. Give each block's position as a box in 0-1000 photo coordinates. Answer with the page_text tool.`;
  async function ocrPage({ image, kind }) {
    const book = kind === 'book';
    const r = await claudeTool({
      system: book ? BOOK_SYSTEM : OCR_SYSTEM, tool: OCR_TOOL, maxTokens: book ? 6000 : 3000, model: S.settings.ocrModel || undefined,
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } }, { type: 'text', text: book ? 'Transcribe the text in this photo.' : 'Transcribe this page.' }],
    });
    return (r.blocks || []).filter(b => b && b.text && Array.isArray(b.box) && b.box.length === 4)
      .map(b => ({ text: String(b.text).trim(), box: b.box.map(v => Math.max(0, Math.min(1000, +v || 0))), vertical: !!b.vertical }));
  }

  // ---------- Jimaku (Japanese subtitles for anime) ----------
  async function jimaku({ op, query, id, episode, url }) {
    const key = (S.settings.jimakuKey || '').trim();
    if (!key) throw new Error('Add your Jimaku API key in Settings (free: jimaku.cc → Account → API key).');
    const get = async u => {
      let res;
      try { res = await fetch(u, { headers: { Authorization: key } }); }
      catch { throw new Error("Couldn't reach jimaku.cc (offline, or the site blocked the request)."); }
      if (res.status === 401) throw new Error('Jimaku did not accept the API key — check it in Settings.');
      if (res.status === 429) throw new Error('Jimaku says too many requests — wait a minute.');
      if (!res.ok) throw new Error(`Jimaku error ${res.status}`);
      return res;
    };
    const API = 'https://jimaku.cc/api';
    if (op === 'search') {
      const r = await (await get(`${API}/entries/search?anime=true&query=${encodeURIComponent(query)}`)).json();
      return r.slice(0, 30).map(e => ({ id: e.id, name: e.name, english_name: e.english_name || '', japanese_name: e.japanese_name || '', anilist_id: e.anilist_id || null }));
    }
    if (op === 'files') {
      const q = episode !== null && episode !== undefined && !Number.isNaN(episode) ? `?episode=${episode}` : '';
      const r = await (await get(`${API}/entries/${id}/files${q}`)).json();
      return r.map(f => ({ url: f.url, name: f.name, size: f.size || 0 }));
    }
    if (op === 'download') {
      if (!/^https:\/\/jimaku\.cc\//.test(url)) throw new Error('Not a Jimaku file.');
      const buf = new Uint8Array(await (await get(url)).arrayBuffer());
      const decode = b => { let t = new TextDecoder('utf-8').decode(b); if (t.includes('\ufffd')) { try { t = new TextDecoder('shift_jis').decode(b); } catch { /* keep utf-8 */ } } return t; };
      if (buf[0] === 0x50 && buf[1] === 0x4b) {
        // a zip of a whole season: take this episode's file
        const files = (await JA.archive.unzip(buf, n => /\.(srt|ass|ssa|vtt)$/i.test(n))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (!files.length) throw new Error('No subtitle file inside that archive.');
        const pick = (episode !== null && episode !== undefined && files.find(f => JA.subs.guessEpisode(f.name.split('/').pop()).ep === episode)) || files[0];
        return { text: decode(pick.data), name: pick.name.split('/').pop() };
      }
      return { text: decode(buf) };
    }
    throw new Error('unknown Jimaku request');
  }

  /** The word the AI says is really written there, as the page needs it (status from Anki, dictionary meaning if any). */
  function aiActualWord(text, r) {
    const word = String(r.actual_word || text).trim(), reading = JA.kana.toHira(String(r.actual_reading || '').trim());
    let rec = null;
    try { rec = E.lookupWords([word])[0]; } catch { /* no dictionary yet */ }
    const fromDict = rec && rec.key && rec.key.startsWith('j:') && rec.meaning;
    const key = fromDict ? rec.key : 't:' + word;
    const info = {
      w: word, r: (fromDict ? rec.reading : reading) === word ? '' : (fromDict ? rec.reading : reading),
      g: fromDict ? rec.meaning : String(r.actual_meaning || ''), k: '', st: rec ? rec.status : JA.ST.UNKNOWN, u: !fromDict, f: rec ? rec.rank : null,
    };
    return { text, key, info, inAnki: info.st >= JA.ST.NEW };
  }

  // ---------- 漢字（かんじ）: readings in brackets become furigana ----------
  /**
   * run = kanji (+ trailing okurigana) just before the bracket, rd = the kana inside it.
   * Returns { n: how many of the trailing kanji the reading belongs to (0 = it isn't a reading), r: reading for those kanji }.
   */
  function furiganaFit(run, rd) {
    const kana = JA.kana.toHira(rd);
    const okuri = (run.match(/[\u3041-\u3096]+$/) || [''])[0];
    const kanji = run.slice(0, run.length - okuri.length);
    if (!kanji || (okuri && !kana.endsWith(okuri))) return { n: 0 };
    const base = kana.slice(0, kana.length - okuri.length);
    if (!base) return { n: 0 };
    if (E.dict.loaded) {
      for (let n = kanji.length; n >= 1; n--) {
        const idxs = E.dict.lookup(kanji.slice(-n) + okuri) || [];
        if (idxs.some(i => E.dict.rows[i][2].some(k => JA.kana.toHira(k) === kana))) return { n, r: base };
      }
    }
    // not in the dictionary (names, rare words): only when the length is plausible for all the kanji
    if (kanji.length <= 4 && base.length >= kanji.length && base.length <= kanji.length * 4) return { n: kanji.length, r: base };
    return { n: 0 };
  }

  // ---------- pitch accent + word audio on cards ----------
  async function loadPitch() {
    try {
      const res = await fetch(browser.runtime.getURL('data/pitch.json.gz'));
      JA.pitch.load(JSON.parse(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text()));
    } catch (e) { console.warn('pitch data failed to load', e); }
  }
  S.enrich = { running: false, done: 0, total: 0, pitch: 0, audio: 0, error: '' };
  /** Fill in pitch graphs and word audio on cards that don't have them yet (runs after each Anki sync). */
  async function enrichCards() {
    if (WEB || S.enrich.running) return;
    S.enrich = { running: true, done: 0, total: 0, pitch: 0, audio: 0, error: '' };
    try {
      const t = (await store.get('enrichTried')).enrichTried || {};
      const tried = { pitch: new Set(t.pitch || []), audio: new Set(t.audio || []) };
      const s = { ...S.settings };
      if (s.wordAudio !== false) {
        // Anki downloads the clips itself; skip this round if the audio site can't be reached
        try { await fetch(JA.anki.audioFor('猫', 'ねこ', 'Audio').url, { mode: 'no-cors', cache: 'no-store' }); } catch { s.wordAudio = false; }
      }
      let lastSave = Date.now();
      const save = () => store.set({ enrichTried: { pitch: [...tried.pitch], audio: [...tried.audio] } });
      const r = await JA.anki.fillPitchAudio(s, tried, p => {
        Object.assign(S.enrich, p);
        if (Date.now() - lastSave > 10e3) { lastSave = Date.now(); save(); }
      });
      Object.assign(S.enrich, r);
      await save();
      // frequency number on every card (hidden) + new cards ordered by it; the full re-order runs once
      if (E.freq.loaded) {
        const { freqOrdered } = await store.get('freqOrdered');
        const f = await JA.anki.fillFreq({ ...S.settings, orderByFreq: S.settings.orderByFreq !== false && freqOrdered !== 1 ? true : false }, (w, rd) => E.rankOf(w, rd), p => Object.assign(S.enrich, { done: p.done, total: p.total }));
        if (S.settings.orderByFreq !== false && freqOrdered !== 1) await store.set({ freqOrdered: 1 });
        else if (f.filled && S.settings.orderByFreq !== false) await JA.anki.fillFreq(S.settings, (w, rd) => E.rankOf(w, rd));
        S.enrich.freq = f;
      }
    } catch (e) { S.enrich.error = e.message; console.warn('pitch/audio fill failed', e); }
    finally { S.enrich.running = false; }
  }

  // ---------- Anki sync (+ shared state with the connector) ----------
  function refreshAnki() {
    if (S.syncPromise) return S.syncPromise;
    S.syncPromise = doRefresh().finally(() => { S.syncPromise = null; });
    return S.syncPromise;
  }

  async function doRefresh() {
    if (WEB) { await phoneSync(); return summary(); }
    S.syncing = true; S.syncProgress = 0;
    try {
      await JA.anki.requestPermission();
      try { await syncShared(); } catch (e) { console.warn('shared state sync failed', e); }
      if (!S.settings.decks.length) { S.ankiOk = true; S.ankiError = 'Pick your Japanese deck(s) in Settings.'; return summary(); }
      const words = await JA.anki.readWords(S.settings, p => (S.syncProgress = p));
      S.words = words;
      S.lastSync = Date.now();
      const { manualKnown } = await store.get('manualKnown');
      E.know.build(words, manualKnown || []);
      await store.set({ ankiWords: words, lastSync: S.lastSync });
      S.ankiOk = true; S.ankiError = '';
      broadcast({ type: 'jar-statuses-changed' });
      phoneSync().catch(() => {});
      enrichCards();
    } catch (e) {
      S.ankiOk = false; S.ankiError = e.message;
      throw e;
    } finally { S.syncing = false; }
    return summary();
  }

  /** Merge our state with the shared file in Anki's media folder and write it back. */
  async function syncShared() {
    const { manualKnown, settingsAt } = await store.get(['manualKnown', 'settingsAt']);
    const local = { manualKnown: manualKnown || [], sentenceBank: E.bank, settings: JA.shared.pickSettings(S.settings), settingsAt: settingsAt || 0 };
    const remote = await JA.shared.read();
    const m = JA.shared.merge(local, remote);
    // settings saved more recently by the Claude connector (e.g. its setup tool) win
    if (remote.settings && (remote.settingsAt || 0) > (settingsAt || 0)) {
      S.settings = { ...S.settings, ...remote.settings };
      await store.set({ settings: S.settings, settingsAt: remote.settingsAt });
      broadcast({ type: 'jar-settings-changed' });
    }
    E.bank = m.sentenceBank;
    E.know.manual = new Set(m.manualKnown);
    await store.set({ manualKnown: m.manualKnown, sentenceBank: E.bank });
    await JA.shared.write(m);
    S.sharedAt = Date.now();
  }

  let pushTimer = null;
  function pushSharedSoon() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      if (S.ankiOk && !WEB) syncShared().catch(() => {});
      phoneSync().catch(() => {});
    }, 20000);
  }

  function summary() {
    return {
      settings: S.settings,
      dict: E.dict.loaded ? E.dict.info : null,
      freq: E.freq.loaded ? { name: E.freq.name, entries: E.freq.rows.length } : null,
      counts: E.know.counts,
      manual: E.know.manual.size,
      sentences: Object.keys(E.bank).length,
      lastSync: S.lastSync, ankiOk: S.ankiOk, ankiError: S.ankiError, syncing: S.syncing, syncProgress: S.syncProgress, sharedAt: S.sharedAt,
      scan: { ...S.scan, titles: S.scanned.length },
      platform: JA.platform || 'extension', dataError: S.dataError || '', dataProgress: JA.safariData ? JA.safariData.progress : '',
      phone: { ...S.phone, enabled: JA.sync.enabled() },
      enrich: S.enrich,
    };
  }

  async function broadcast(msg) {
    try {
      const tabs = await browser.tabs.query({});
      for (const t of tabs) browser.tabs.sendMessage(t.id, msg).catch(() => {});
    } catch { /* ignore */ }
  }

  function statusForKey(key) {
    if (E.know.manual.has(key)) return JA.ST.MANUAL;
    if (key.startsWith('j:')) {
      const idx = E.dict.byId ? E.dict.byId.get(key.slice(2)) : undefined;
      return idx !== undefined ? E.know.statusOf([idx], '', '', key) : JA.ST.UNKNOWN;
    }
    const t = key.slice(2);
    return E.know.statusOf([], t, t, key);
  }

  // ---------- cards ----------
  async function addCards(items) {
    const prepared = E.prepareCards(items);
    const r = WEB ? await queueCards(prepared) : await JA.anki.addCards(prepared, S.settings);
    for (const it of r.addedItems || []) {
      E.know.setStatus(it.word, it.reading, JA.ST.NEW);
      S.words.push({ word: it.word, reading: it.reading, status: JA.ST.NEW, ...(WEB ? { local: true } : {}) });
    }
    await store.set({ ankiWords: S.words });
    broadcast({ type: 'jar-statuses-changed' });
    const noSentence = (r.addedItems || []).filter(it => !it.sentence).length;
    return { added: r.added, failed: r.failed, noSentence, queued: !!r.queued };
  }

  /** Phone: cards wait in the sync queue until the Firefox extension adds them to Anki. */
  async function queueCards(items) {
    if (!JA.sync.enabled()) throw new Error('Link this phone to Firefox first (Settings → Link with Firefox), so cards can reach Anki.');
    const slim = items.map(({ key, word, reading, meaning, sentence, surface, source, tags, kanji }) => ({ key, word, reading, meaning, sentence, surface, source, tags, kanji }));
    for (let i = 0; i < slim.length; i += 200) await JA.sync.queueAdd(slim.slice(i, i + 200));
    S.phone.pending = (S.phone.pending || 0) + slim.length;
    return { added: slim.length, addedItems: items, failed: [], queued: true };
  }

  // ---------- phone <-> Firefox sync ----------
  let phonePromise = null;
  function phoneSync() {
    if (!JA.sync.enabled()) return Promise.resolve(summary());
    if (phonePromise) return phonePromise;
    phonePromise = doPhoneSync().finally(() => { phonePromise = null; });
    return phonePromise;
  }

  async function doPhoneSync() {
    S.phone.busy = true;
    const errors = [];
    const seen = S.phone.seen || (S.phone.seen = {});
    try {
      // what changed on the server since we last looked (tiny request)
      const times = Object.fromEntries((await JA.sync.times()).map(r => [r.kind, r.updated_at]));
      const need = ['words', 'shared'].filter(k => times[k] && times[k] !== seen[k]);
      const remote = need.length ? Object.fromEntries((await JA.sync.get(need)).map(r => [r.kind, r])) : {};

      // 1. cards made on the phone -> Anki (Firefox), first, so nothing else can hold them up
      if (!WEB) {
        try {
          const pending = await JA.sync.queuePending();
          S.phone.pending = pending.length;
          if (pending.length && S.ankiOk) {
            for (let i = 0; i < pending.length; i += 100) {
              const part = pending.slice(i, i + 100);
              for (const p of part) if (!(p.item.freq > 0)) p.item.freq = E.rankOf(p.item.word, p.item.reading) || null;
              const r = await JA.anki.addCards(part.map(p => p.item), S.settings);
              const added = new Set(r.addedItems);
              const dupes = new Set(r.failed.filter(f => /duplicate/i.test(f.reason)).map(f => f.word));
              const done = part.filter(p => added.has(p.item) || dupes.has(p.item.word)).map(p => p.id);
              if (done.length) await JA.sync.queueDone(done);
              for (const it of r.addedItems) { E.know.setStatus(it.word, it.reading, JA.ST.NEW); S.words.push({ word: it.word, reading: it.reading, status: JA.ST.NEW }); }
              S.phone.fromPhone = (S.phone.fromPhone || 0) + r.added;
              S.phone.pending -= done.length;
            }
            await store.set({ ankiWords: S.words });
            S.lastSync = Date.now(); // the word list changed: publish it below
          }
        } catch (e) { errors.push('cards: ' + e.message); }
      }

      // 2. the Anki word list (Firefox publishes, phone reads)
      try {
        if (WEB) {
          if (remote.words) {
            const local = S.words.filter(w => w.status === JA.ST.NEW && w.local); // queued here, not yet in Anki
            S.words = JA.sync.unpackWords(remote.words.data.words);
            const have = new Set(S.words.map(w => w.word));
            for (const w of local) if (!have.has(w.word)) S.words.push(w);
            S.lastSync = new Date(remote.words.updated_at).getTime();
            seen.words = remote.words.updated_at;
            await store.set({ ankiWords: S.words, lastSync: S.lastSync });
          }
          S.phone.pending = 0;
        } else if (S.words.length && (!times.words || (S.lastSync && S.lastSync > new Date(times.words).getTime()))) {
          seen.words = await JA.sync.put('words', { words: JA.sync.packWords(S.words.filter(w => !w.local)), at: S.lastSync });
        } else if (remote.words) seen.words = remote.words.updated_at;
      } catch (e) { errors.push('words: ' + e.message); }

      // 3. marked-known words and saved sentences (both ways), compressed, only uploaded when changed
      try {
        const { manualKnown } = await store.get('manualKnown');
        let mk = manualKnown || [];
        if (remote.shared) {
          const r = await JA.sync.unpackShared(remote.shared.data);
          const m = JA.shared.merge({ manualKnown: mk, sentenceBank: E.bank }, { manualKnown: r.manualKnown, sentenceBank: r.sentenceBank });
          E.bank = m.sentenceBank; mk = m.manualKnown;
          seen.shared = remote.shared.updated_at;
          await store.set({ manualKnown: mk, sentenceBank: E.bank });
        }
        E.know.manual = new Set(mk);
        const packed = await JA.sync.packShared(mk, E.bank);
        const hash = await JA.sync.digest(packed.json);
        if (hash !== S.phone.sharedHash) {
          seen.shared = await JA.sync.put('shared', packed.data);
          S.phone.sharedHash = hash;
        }
      } catch (e) { errors.push('sentences: ' + e.message); }

      if (WEB) E.know.build(S.words, [...E.know.manual]);
      S.phone.at = Date.now();
      S.phone.error = errors.join(' · ');
      broadcast({ type: 'jar-statuses-changed' });
    } catch (e) {
      S.phone.error = e.message;
    } finally {
      S.phone.busy = false;
      store.set({ phoneSync: { at: S.phone.at, error: S.phone.error, fromPhone: S.phone.fromPhone, seen: S.phone.seen, sharedHash: S.phone.sharedHash } });
    }
    return summary();
  }


  async function markKnown(keys, on = true) {
    for (const k of keys) on ? E.know.manual.add(k) : E.know.manual.delete(k);
    await store.set({ manualKnown: [...E.know.manual] });
    broadcast({ type: 'jar-statuses-changed' });
    pushSharedSoon();
    return { ok: true };
  }

  async function bankSentences(items) {
    for (const it of items) JA.shared.addSentences(E.bank, it.key, [{ s: it.sentence, w: it.surface, src: it.source }]);
    await store.set({ sentenceBank: E.bank });
    pushSharedSoon();
    return { ok: true };
  }

  // ---------- frequency ----------
  async function setFrequency(data) {
    await JA.dict.idbSet('freq', data);
    E.freq.load(data);
    broadcast({ type: 'jar-statuses-changed' });
    return summary();
  }
  async function downloadJitenFrequency() {
    const res = await fetch('https://api.jiten.moe/api/frequency-list/download?downloadType=yomitan', { headers: S.settings.jitenKey ? { 'X-Api-Key': S.settings.jitenKey } : {} });
    if (!res.ok) throw new Error(`Jiten returned ${res.status}. Try again in a minute, or import a file instead.`);
    const data = await JA.freq.parseFile(await res.arrayBuffer(), 'jiten');
    if (!data.name || data.name === 'Frequency list') data.name = 'Jiten (global)';
    return setFrequency(data);
  }

  // ---------- Jiten scan ----------
  async function jitenScan({ types, perType, pages }) {
    if (S.scan.running) return S.scan;
    S.scan = { running: true, done: 0, total: 0, message: 'Loading title lists…', at: S.scan.at, error: '' };
    (async () => {
      try {
        const decks = [];
        for (const t of types) {
          for (let off = 0; off < perType; off += 50) {
            S.scan.message = `Loading ${JA.jiten.TYPES[t] || t} titles…`;
            const list = await JA.jiten.listDecks({ mediaType: t, offset: off, sortBy: 'popularity' });
            list.forEach(d => { if (d.type === undefined) d.type = t; });
            decks.push(...list.slice(0, perType - off));
            if (list.length < 50) break;
          }
        }
        if (!decks.length) throw new Error('Jiten returned no titles. Open Settings → Diagnostics → "Test Jiten" and send the output.');
        S.scan.total = decks.length;
        const items = [];
        for (const d of decks) {
          S.scan.message = `Reading vocabulary: ${d.title}`;
          try {
            const words = await JA.jiten.vocab(d.id, { limit: 200, sortBy: 'deckFreq', pages });
            items.push({ deck: d, words: words.map(w => ({ spelling: w.spelling, reading: w.reading, occ: w.occ, meaning: (w.meaning || '').slice(0, 90) })) });
          } catch (e) { console.warn('vocab failed', d.id, e); }
          S.scan.done++;
          if (S.scan.done % 10 === 0) S.scanned = items.slice();
        }
        S.scanned = items;
        S.scan.at = Date.now();
        await store.set({ jitenScan: { at: S.scan.at, items } });
        S.scan.message = `Scanned ${items.length} titles.`;
      } catch (e) {
        S.scan.error = e.message; S.scan.message = '';
      } finally { S.scan.running = false; }
    })();
    return S.scan;
  }

  function recommendations(opts) {
    const r = JA.recommend.analyze(S.scanned, E.know, opts);
    const withRank = u => {
      const b = JA.shared.bestSentence(E.bank, u.key);
      return { ...u, rank: E.freq.loaded ? rankOfKey(u.key, u.word) : null, sentence: b ? b.s : '', surface: b ? b.w : '' };
    };
    const slim = t => ({ ...t, unknown: t.unknown.slice(0, 60).map(withRank) });
    return { titles: r.titles.map(slim), recommended: r.recommended.map(slim), gapList: r.gapList.map(withRank), unlocked: r.unlocked, at: S.scan.at };
  }
  function rankOfKey(key, word) {
    if (key.startsWith('j:') && E.dict.byId) { const i = E.dict.byId.get(key.slice(2)); if (i !== undefined) return E.freq.rankOfEntry(E.dict, i); }
    return E.freq.rankOfTerm(word);
  }

  // ---------- messages ----------
  const SYNC_KEYS = ['decks', 'wordFields', 'readingFields', 'matureDays', 'suspended', 'ankiUrl', 'ankiKey'];
  const H = {
    getState: () => summary(),
    async saveSettings({ settings }) {
      const before = JSON.stringify(SYNC_KEYS.map(k => S.settings[k]));
      S.settings = { ...S.settings, ...settings };
      await store.set({ settings: S.settings, settingsAt: Date.now() });
      configure();
      if (before !== JSON.stringify(SYNC_KEYS.map(k => S.settings[k]))) refreshAnki().catch(() => {});
      else pushSharedSoon();
      broadcast({ type: 'jar-settings-changed' });
      return summary();
    },
    refreshAnki: () => refreshAnki(),
    phoneSync: () => phoneSync(),
    async inboxAdd({ item }) {
      if (!JA.sync.enabled()) throw new Error('Link a phone first (Settings → Phone).');
      await JA.sync.inboxAdd({ title: item.title, url: item.url, text: String(item.text || '').slice(0, 400000), at: Date.now() });
      return { ok: true };
    },
    inboxTake: () => (JA.sync.enabled() ? JA.sync.inboxTake() : []),
    async setSyncKey({ key }) {
      const k = key === 'new' ? JA.sync.newKey() : JA.sync.normalize(key);
      if (k && k.length < 20) throw new Error('That sync code looks too short.');
      S.settings.syncKey = k;
      await store.set({ settings: S.settings });
      configure();
      S.lastSync = WEB ? null : S.lastSync;
      S.phone.seen = {}; S.phone.sharedHash = null;
      if (k) await phoneSync(); else S.phone = { at: null, error: '', busy: false, pending: 0, fromPhone: 0 };
      return summary();
    },
    async reloadDictionary() {
      const c = await JA.dict.idbGet('jmdict');
      if (c) E.dict.load(c);
      E.freq.entryCache = new Map();
      const { manualKnown } = await store.get('manualKnown');
      E.know.build(S.words, manualKnown || []);
      broadcast({ type: 'jar-statuses-changed' });
      return summary();
    },
    async retryData() { S.dataError = ''; S.dataReady = JA.safariData.ensure(E, true).then(() => status('ready'), e => { S.dataError = e.message; }); await S.dataReady; return summary(); },
    async reloadFrequency() { const f = await JA.dict.idbGet('freq'); if (f) E.freq.load(f); broadcast({ type: 'jar-statuses-changed' }); return summary(); },
    downloadJitenFrequency: () => downloadJitenFrequency(),
    tokenize: ({ texts }) => tokenizeSeen(texts),
    markSeen: m => markSeen(m),
    seenReport: m => seenReport(m),
    aiExplain: m => aiExplain(m),
    jimaku: m => jimaku(m),
    ocrPage: m => ocrPage(m),
    furiganaFit: ({ pairs }) => pairs.map(([run, rd]) => furiganaFit(run, rd)),
    // ---- subtitles on other websites: find the frame with the video, open the side panel in the page
    async subsStart(msg, sender) {
      const tabId = msg.tabId || (sender.tab && sender.tab.id);
      if (tabId === undefined) throw new Error('No tab');
      const nonce = Math.random().toString(36).slice(2);
      const found = [];
      subsProbes.set(nonce, found);
      await browser.tabs.sendMessage(tabId, { type: 'jar-subs-probe', nonce }).catch(() => {});
      await new Promise(r => setTimeout(r, 500));
      subsProbes.delete(nonce);
      found.sort((a, b) => b.area - a.area);
      const videoFrame = found.length ? found[0].frameId : null;
      if (videoFrame !== null) await browser.tabs.sendMessage(tabId, { type: 'jar-subs-attach' }, { frameId: videoFrame }).catch(() => {});
      await browser.tabs.sendMessage(tabId, { type: 'jar-subs-sidebar', videoFrame }, { frameId: 0 });
      return { videoFrame, frames: found.length };
    },
    subsHasVideo(msg, sender) { const f = subsProbes.get(msg.nonce); if (f) f.push({ frameId: sender.frameId || 0, area: msg.area }); return true; },
    async subsRelay(msg, sender) {
      if (!sender.tab) throw new Error('No tab');
      await browser.tabs.sendMessage(sender.tab.id, msg.msg, { frameId: msg.to || 0 });
      return true;
    },
    statuses: ({ keys }) => Object.fromEntries(keys.map(k => [k, statusForKey(k)])),
    addCards: ({ items }) => addCards(items),
    markKnown: ({ keys, on }) => markKnown(keys, on),
    bankSentences: ({ items }) => bankSentences(items),
    analyzeText: ({ text, source }) => { const r = E.analyzeText(text, source || 'Pasted text'); store.set({ sentenceBank: E.bank }); return r.words; },
    lookupWords: ({ words }) => E.lookupWords(words),
    async analyzeBook({ chapters, source }) {
      const r = E.analyzeBook(chapters, { source, countLearning: S.settings.countLearning });
      await store.set({ sentenceBank: E.bank });
      pushSharedSoon();
      return r;
    },
    nextWords: (o) => E.nextWords(o),
    freqProfile: () => E.freqProfile({ countLearning: S.settings.countLearning !== false }),
    /** Frequency + coverage of any text (a page, subtitles, a photo) without saving sentences. */
    mediaStats: ({ text }) => { const r = E.analyzeBook([{ title: '', text }], { countLearning: S.settings.countLearning !== false, bankLimit: 0 }); return { coverage: r.coverage, tokens: r.tokens, uniqueWords: r.uniqueWords, uniqueKnown: r.uniqueKnown, freq: r.freq }; },
    ankiDecks: () => JA.anki.requestPermission().then(() => JA.anki.deckNames()),
    ankiModels: () => JA.anki.modelNames(),
    ankiModelFields: ({ name }) => JA.anki.modelFields(name),
    ankiSampleFields: ({ decks }) => JA.anki.sampleFields(decks),
    jitenDiagnostics: () => JA.jiten.diagnostics(),
    jitenScan: (o) => jitenScan(o),
    jitenScanStatus: () => ({ ...S.scan, titles: S.scanned.length }),
    recommendations: (o) => recommendations(o),
  };
  const subsProbes = new Map();
  JA.handlers = H;

  // messages that don't need the dictionary answer as soon as settings are loaded
  const NO_DATA = new Set(['getState', 'saveSettings', 'setSyncKey', 'phoneSync', 'inboxAdd', 'inboxTake', 'retryData', 'refreshAnki',
    'subsStart', 'subsHasVideo', 'subsRelay', 'subsProbeReply']);
  // sendResponse + `return true` works in every browser (Safari doesn't always pass a returned promise back)
  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const h = msg && H[msg.type];
    if (!h) return undefined;
    S.ready.then(() => (NO_DATA.has(msg.type) ? null : S.dataReady)).then(() => h(msg, sender || {}))
      .then(r => ({ ok: true, r }), e => ({ ok: false, error: e.message || String(e) }))
      .then(res => { try { sendResponse(res); } catch { /* page closed */ } });
    return true;
  });

  if (browser.commands && browser.commands.onCommand) {
    browser.commands.onCommand.addListener(async (cmd) => {
      if (cmd !== 'parse-page') return;
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab) browser.tabs.sendMessage(tab.id, { type: 'jar-toggle' }).catch(() => {});
    });
  }
  if (browser.runtime.onInstalled) {
    browser.runtime.onInstalled.addListener(({ reason }) => {
      if (reason === 'install') browser.tabs.create({ url: browser.runtime.getURL('pages/options.html') });
    });
  }

  status('starting');
  S.ready = init().then(() => { if (JA.platform !== 'safari') status('ready'); }, e => { status('start failed', e.message || String(e)); throw e; });
})();
