#!/usr/bin/env node
/* Anki + Japanese connector for Claude (MCP over stdio, no dependencies).
 * Uses the same word engine as the "JP Reader for Anki" Firefox extension and shares its
 * settings, "marked known" words and saved sentences through a file in Anki's media folder. */
'use strict';
const fs = require('fs');
const path = require('path');

const LIB = path.join(__dirname, 'lib');
for (const f of ['kana', 'deinflect', 'archive', 'dictionary', 'tokenizer', 'frequency', 'shared', 'engine', 'pitch', 'anki']) require(path.join(LIB, f + '.js'));
const JA = globalThis.JA;
const VERSION = '2.4.1';
const log = (...a) => process.stderr.write('[anki-jp] ' + a.join(' ') + '\n');

const DEFAULTS = {
  decks: (process.env.JP_DECKS || '').split(',').map(s => s.trim()).filter(Boolean),
  wordFields: ['Expression', 'Word', 'Vocab', 'VocabKanji', 'Kanji', 'Japanese', 'Front', 'Key'],
  readingFields: ['Reading', 'ExpressionReading', 'VocabFurigana', 'Furigana', 'Kana', 'Hiragana', 'WordReading'],
  matureDays: 21, suspended: 'known', countLearning: true,
  targetDeck: 'Japanese', noteType: 'JP Reader Vocab', fieldMap: {}, tags: ['jp-reader'],
};
JA.anki.configure({ url: process.env.ANKI_CONNECT_URL || 'http://127.0.0.1:8765', key: process.env.ANKI_CONNECT_KEY || '' });

// ---------------- data files (JMdict + frequency list) ----------------
const DATA_DIR = process.env.JP_DATA_DIR && !process.env.JP_DATA_DIR.includes('${')
  ? process.env.JP_DATA_DIR : path.join(require('os').homedir(), 'Documents', 'JP Reader');
function findData() {
  let jm = process.env.JMDICT, fq = process.env.FREQ;
  if ((!jm || !fq) && fs.existsSync(DATA_DIR)) {
    const files = fs.readdirSync(DATA_DIR).filter(f => !f.startsWith('.')).map(f => path.join(DATA_DIR, f));
    if (!jm) jm = files.find(f => /jmdict/i.test(path.basename(f)));
    const cand = files.filter(f => f !== jm && /\.(zip|csv|tsv)$/i.test(f));
    if (!fq) fq = cand.find(f => /freq/i.test(path.basename(f))) || cand[0];
  }
  return { jm, fq };
}

const E = new JA.Engine();
// pitch-accent data ships with the connector (Kanjium, CC BY-SA 4.0)
try { JA.pitch.load(JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'pitch.json.gz'))))); }
catch (e) { process.stderr.write('pitch data not loaded: ' + e.message + '\n'); }
const pitchTried = { pitch: new Set(), audio: new Set() };
let settings = { ...DEFAULTS };
let shared = JA.shared.empty();
let knowAt = 0, sharedAt = 0;
let dataReady = null;
const notes = [];

/** Download JMdict (from the jmdict-simplified GitHub releases) and Jiten's frequency list if missing. */
async function downloadMissing() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let { jm, fq } = findData();
  if (!jm && !process.env.JMDICT) {
    try {
      log('downloading JMdict…');
      const rel = await (await fetch('https://api.github.com/repos/scriptin/jmdict-simplified/releases/latest', { headers: { 'User-Agent': 'anki-jp-connector', Accept: 'application/vnd.github+json' } })).json();
      const asset = (rel.assets || []).find(a => /^jmdict-eng-\d[\w.+-]*\.json\.zip$/.test(a.name));
      if (!asset) throw new Error('no jmdict-eng zip in the latest release');
      const buf = Buffer.from(await (await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'anki-jp-connector' } })).arrayBuffer());
      fs.writeFileSync(path.join(DATA_DIR, asset.name), buf);
      log(`saved ${asset.name} (${Math.round(buf.length / 1e6)} MB)`);
    } catch (e) { notes.push('Could not download JMdict automatically (' + e.message + '). Download jmdict-eng-….json.zip from github.com/scriptin/jmdict-simplified/releases into ' + DATA_DIR); }
  }
  if (!fq && !process.env.FREQ) {
    try {
      log('downloading Jiten frequency list…');
      const res = await fetch('https://api.jiten.moe/api/frequency-list/download?downloadType=yomitan', { headers: { 'User-Agent': 'anki-jp-connector' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      await JA.freq.parseFile(buf, 'jiten'); // validate before saving
      fs.writeFileSync(path.join(DATA_DIR, 'jiten-frequency.zip'), buf);
      log('saved jiten-frequency.zip');
    } catch (e) { notes.push('Could not download Jiten\'s frequency list automatically (' + e.message + '). Put any Yomitan frequency .zip or CSV into ' + DATA_DIR); }
  }
}

async function loadData() {
  await downloadMissing();
  const { jm, fq } = findData();
  if (jm && fs.existsSync(jm)) {
    const cache = path.join(path.dirname(jm), '.cache-' + path.basename(jm) + '.json');
    const st = fs.statSync(jm);
    let c = null;
    try { const x = JSON.parse(fs.readFileSync(cache, 'utf8')); if (x.srcMtime === st.mtimeMs) c = x; } catch { /* no cache */ }
    if (!c) {
      log('reading JMdict (first run takes ~20 s)…');
      const text = await JA.archive.readJsonText(fs.readFileSync(jm), jm);
      c = JA.dict.compact(JSON.parse(text));
      c.srcMtime = st.mtimeMs;
      try { fs.writeFileSync(cache, JSON.stringify(c)); } catch { /* read-only folder is fine */ }
    }
    E.dict.load(c);
    log(`dictionary: ${c.rows.length} entries`);
  } else notes.push('No JMdict file found: put jmdict-eng-….json.zip in the connector\'s data folder (or set JMDICT). Meanings and conjugation handling are off until then.');
  if (fq && fs.existsSync(fq)) {
    const f = await JA.freq.parseFile(fs.readFileSync(fq), path.basename(fq));
    if (/^Frequency list/.test(f.name)) f.name = path.basename(fq);
    E.freq.load(f);
    log(`frequency: ${f.name}, ${f.rows.length} words`);
  } else notes.push('No frequency list found: put a Yomitan frequency .zip or CSV in the data folder (or set FREQ) to enable jp_next_words and ranks.');
}

/** Pull shared state from Anki (settings, marked-known, sentences) and rebuild what-you-know. */
async function refresh(force = false) {
  await dataReady;
  const now = Date.now();
  if (force || now - sharedAt > 60e3) {
    await JA.anki.requestPermission().catch(() => {});
    shared = await JA.shared.read();
    settings = { ...DEFAULTS, ...(shared.settings || {}) };
    if (!settings.decks.length && DEFAULTS.decks.length) settings.decks = DEFAULTS.decks;
    E.bank = shared.sentenceBank || {};
    sharedAt = now;
  }
  if (force || now - knowAt > 10 * 60e3) {
    if (!settings.decks.length) throw new Error('No Japanese decks configured. Pick them in the Firefox extension\'s settings and press "Save & sync" (or set JP_DECKS for this connector).');
    const words = await JA.anki.readWords(settings);
    E.know.build(words, shared.manualKnown || []);
    knowAt = now;
  } else E.know.manual = new Set(shared.manualKnown || []);
}

async function saveShared() {
  const cur = await JA.shared.read();
  const m = JA.shared.merge(cur, { manualKnown: [...E.know.manual], sentenceBank: E.bank, settings: null, settingsAt: 0 });
  await JA.shared.write(m);
  shared = m;
}

const STATUS = ['not in Anki', 'new card', 'learning', 'known', 'marked known'];
const slimWord = w => {
  const o = { word: w.word };
  if (w.reading) o.reading = w.reading;
  if (w.meaning) o.meaning = w.meaning.slice(0, 120);
  if (w.rank) o.frequency_rank = w.rank;
  if (w.status !== undefined) o.status = STATUS[w.status];
  if (w.count > 1) o.count = w.count;
  if (w.sentence) o.sentence = w.sentence;
  return o;
};

// ---------------- tools ----------------
const S = (props, required = []) => ({ type: 'object', properties: props, required });
const str = d => ({ type: 'string', description: d });
const int = (d, def) => ({ type: 'integer', description: d, ...(def !== undefined ? { default: def } : {}) });

const TOOLS = [
  // --- Japanese (shared with the Firefox extension) ---
  {
    name: 'jp_status',
    description: 'Overview of the Japanese setup: which Anki decks count as your vocabulary, how many words are known/learning/new, whether the dictionary and frequency list are loaded, and how many reading sentences the Firefox extension has saved.',
    inputSchema: S({}),
    run: async () => {
      await refresh(true);
      return {
        decks: settings.decks, target_deck_for_new_cards: settings.targetDeck, note_type: settings.noteType,
        words: E.know.counts, marked_known: E.know.manual.size,
        dictionary: E.dict.loaded ? E.dict.info : null, frequency_list: E.freq.loaded ? { name: E.freq.name, words: E.freq.rows.length } : null,
        saved_sentences: Object.keys(E.bank).length, shared_with_extension: !!shared.updatedAt, notes,
      };
    },
  },
  {
    name: 'jp_setup',
    description: 'One-time (re-runnable) setup: creates the Anki deck for new Japanese cards, creates or restyles the "JP Reader Vocab" note type (word with its sentence underneath, reading and meaning on the back, day and night themes), and saves the deck choices to the shared file so the Firefox extension picks them up on its next sync.',
    inputSchema: S({
      deck: str('Deck for new cards (default "Japanese")'),
      vocab_decks: { type: 'array', items: { type: 'string' }, description: 'Decks whose cards count as words the user knows (default: the same deck)' },
    }),
    run: async ({ deck = 'Japanese', vocab_decks }) => {
      await JA.anki.requestPermission();
      await JA.anki.call('createDeck', { deck });
      await JA.anki.ensureModel();
      const decks = vocab_decks && vocab_decks.length ? vocab_decks : [deck];
      const cur = await JA.shared.read();
      cur.settings = { ...DEFAULTS, ...(cur.settings || {}), decks, targetDeck: deck, noteType: JA.anki.MODEL, fieldMap: {} };
      cur.settingsAt = Date.now();
      await JA.shared.write(cur);
      shared = cur; settings = { ...DEFAULTS, ...cur.settings }; knowAt = 0; sharedAt = Date.now();
      await dataReady;
      return {
        deck, vocab_decks: decks, note_type: JA.anki.MODEL, styled: true,
        dictionary: E.dict.loaded ? `${E.dict.info.entries} entries` : 'not loaded', frequency_list: E.freq.loaded ? E.freq.name : 'not loaded',
        data_folder: DATA_DIR, notes,
      };
    },
  },
  {
    name: 'jp_analyze_text',
    description: 'Split Japanese text into words and check each against the user\'s Anki: returns coverage (% of words known) and the words that are not known yet, with reading, meaning, frequency rank and the sentence they appear in. Use it to judge whether a text is at the user\'s level, or to check that an example sentence you wrote uses mostly known words (aim for exactly one unknown word: the target).',
    inputSchema: S({ text: str('Japanese text'), source: str('Where the text is from (stored with saved sentences)') }, ['text']),
    run: async ({ text, source }) => {
      await refresh();
      const r = E.analyzeText(text, source || 'Claude');
      const by = st => r.words.filter(w => Math.min(w.status, 3) === st);
      return {
        coverage_percent: Math.round(r.coverage * 10) / 10, words_counted: r.tokens,
        not_in_anki: by(0).slice(0, 80).map(slimWord), new_cards: by(1).slice(0, 30).map(slimWord), learning: by(2).slice(0, 30).map(slimWord),
      };
    },
  },
  {
    name: 'jp_next_words',
    description: 'The most common words (by the user\'s frequency list) that are not in their Anki yet and not marked known, in frequency order. Includes a real sentence when the user has met the word while reading with the Firefox extension.',
    inputSchema: S({ limit: int('How many words', 30), offset: int('Skip this many (for paging)', 0), max_rank: int('Only words ranked at or above this') }),
    run: async ({ limit = 30, offset = 0, max_rank }) => {
      await refresh();
      return E.nextWords({ limit, offset, maxRank: max_rank || Infinity }).map(slimWord);
    },
  },
  {
    name: 'jp_lookup',
    description: 'Look up Japanese words: reading, meaning, frequency rank, whether the user knows them (from Anki) and a saved sentence if there is one.',
    inputSchema: S({ words: { type: 'array', items: { type: 'string' } } }, ['words']),
    run: async ({ words }) => { await refresh(); return E.lookupWords(words).map(slimWord); },
  },
  {
    name: 'jp_add_sentence_cards',
    description: 'Add Japanese sentence cards to Anki using the same deck, note type and tags as the Firefox extension (front: the word with its sentence underneath; back: reading, pitch-accent graph, audio of the word and meaning). Reading and meaning are filled from JMdict when left out. If no sentence is given, a sentence the user actually read is used when available; otherwise the card is tagged "needs-sentence". When writing a sentence yourself, keep it short and natural and use words the user already knows (check with jp_analyze_text).',
    inputSchema: S({
      cards: {
        type: 'array',
        items: S({ word: str('Dictionary form, e.g. 食べる'), sentence: str('Sentence containing the word'), surface: str('The exact form used in the sentence (to bold it), e.g. 食べた'), reading: str('Kana reading'), meaning: str('English meaning'), source: str('Where it came from') }, ['word']),
      },
      deck: str('Override the deck (defaults to the extension\'s deck for new cards)'),
    }, ['cards']),
    run: async ({ cards, deck }) => {
      await refresh();
      const prepared = E.prepareCards(cards.map(c => ({ ...c, source: c.source || 'Claude' })));
      const r = await JA.anki.addCards(prepared, { ...settings, targetDeck: deck || settings.targetDeck });
      for (const it of r.addedItems || []) E.know.setStatus(it.word, it.reading, JA.ST.NEW);
      return {
        added: r.added, deck: deck || settings.targetDeck,
        without_sentence: (r.addedItems || []).filter(i => !i.sentence).map(i => i.word),
        skipped: r.failed,
      };
    },
  },
  {
    name: 'jp_fill_pitch_audio',
    description: 'Give the JP Reader cards in Anki a pitch-accent graph (dots and lines), an audio clip of the word (not the sentence) and a hidden frequency number where they are missing, and queue new cards most-common-first. New cards get both automatically; this fills older cards. Anki downloads each audio clip, so a large deck can take several minutes.',
    inputSchema: S({ pitch: { type: 'boolean', description: 'Add pitch graphs (default true)' }, audio: { type: 'boolean', description: 'Add word audio (default true)' } }),
    run: async ({ pitch = true, audio = true }) => {
      const r = await JA.anki.fillPitchAudio({ ...settings, pitchAccent: pitch, wordAudio: audio }, pitchTried);
      await dataReady;
      const f = await JA.anki.fillFreq(settings, (w, rd) => E.rankOf(w, rd));
      return { pitch_graphs_added: r.pitch, audio_requested: r.audio, notes_checked: r.checked || 0, frequency_numbers_added: f.filled, new_cards_reordered: f.moved, note: 'Words without a known pitch accent, or with no recording, are left empty. New cards are queued most-common-first.' };
    },
  },
  {
    name: 'jp_cards_needing_sentences',
    description: 'Cards (from the extension or this connector) that still have no example sentence (tag "needs-sentence"). Write a sentence for each and save it with jp_set_sentence.',
    inputSchema: S({ limit: int('Max cards', 20) }),
    run: async ({ limit = 20 }) => JA.anki.notesNeedingSentence(limit),
  },
  {
    name: 'jp_set_sentence',
    description: 'Put an example sentence on an existing card (the word is shown in bold) and remove its "needs-sentence" tag.',
    inputSchema: S({ note_id: int('Note id'), sentence: str('The sentence'), surface: str('Exact form of the word as it appears in the sentence, for bolding') }, ['note_id', 'sentence']),
    run: async ({ note_id, sentence, surface }) => { await refresh(); return JA.anki.setSentence(note_id, sentence, surface, settings); },
  },
  {
    name: 'jp_mark_known',
    description: 'Mark words as known without making cards (shared with the Firefox extension, so they stop being highlighted and recommended there too). Pass unmark=true to undo.',
    inputSchema: S({ words: { type: 'array', items: { type: 'string' } }, unmark: { type: 'boolean', default: false } }, ['words']),
    run: async ({ words, unmark }) => {
      await refresh(true);
      const keys = E.lookupWords(words).map(w => w.key);
      for (const k of keys) unmark ? E.know.manual.delete(k) : E.know.manual.add(k);
      await saveShared();
      return { [unmark ? 'unmarked' : 'marked_known']: words.length };
    },
  },

  // --- General Anki ---
  { name: 'list_decks', description: 'List all Anki deck names.', inputSchema: S({}), run: () => JA.anki.deckNames() },
  { name: 'create_deck', description: 'Create a deck (use "Parent::Child" for subdecks).', inputSchema: S({ name: str('Deck name') }, ['name']), run: ({ name }) => JA.anki.call('createDeck', { deck: name }) },
  {
    name: 'deck_stats', description: 'New / learning / due counts and total cards for a deck.', inputSchema: S({ deck: str('Deck name') }, ['deck']),
    run: async ({ deck }) => { const s = await JA.anki.call('getDeckStats', { decks: [deck] }); const x = Object.values(s || {})[0] || {}; return { deck, new: x.new_count, learning: x.learn_count, due_review: x.review_count, total_cards: x.total_in_deck }; },
  },
  {
    name: 'list_note_types', description: 'Note types and their field names.', inputSchema: S({}),
    run: async () => { const out = {}; for (const m of await JA.anki.modelNames()) out[m] = await JA.anki.modelFields(m); return out; },
  },
  {
    name: 'add_notes',
    description: 'Add notes of any note type. notes = list of {field: value} objects. For Japanese vocabulary prefer jp_add_sentence_cards.',
    inputSchema: S({ deck: str('Deck'), note_type: str('Note type, e.g. Basic or Cloze'), notes: { type: 'array', items: { type: 'object' } }, tags: { type: 'array', items: { type: 'string' } }, allow_duplicates: { type: 'boolean', default: false } }, ['deck', 'note_type', 'notes']),
    run: async ({ deck, note_type, notes: ns, tags = [], allow_duplicates = false }) => {
      await JA.anki.call('createDeck', { deck });
      const payload = ns.map(fields => ({ deckName: deck, modelName: note_type, fields, tags, options: { allowDuplicate: allow_duplicates } }));
      const can = await JA.anki.call('canAddNotesWithErrorDetail', { notes: payload }).catch(async () => (await JA.anki.call('canAddNotes', { notes: payload })).map(ok => ({ canAdd: ok, error: ok ? null : 'cannot add' })));
      const good = payload.filter((_, i) => can[i].canAdd);
      const ids = good.length ? await JA.anki.call('addNotes', { notes: good }) : [];
      return { added: ids.filter(Boolean).length, failed: payload.map((n, i) => (!can[i].canAdd ? { fields: n.fields, reason: can[i].error } : null)).filter(Boolean) };
    },
  },
  {
    name: 'search_notes', description: 'Search notes with Anki search syntax (deck:Name, tag:x, is:due, added:7, "front:*word*").',
    inputSchema: S({ query: str('Anki search'), limit: int('Max results', 50) }, ['query']),
    run: async ({ query, limit = 50 }) => {
      const ids = (await JA.anki.call('findNotes', { query })).slice(0, limit);
      if (!ids.length) return [];
      return (await JA.anki.call('notesInfo', { notes: ids })).map(n => ({ note_id: n.noteId, note_type: n.modelName, fields: Object.fromEntries(Object.entries(n.fields).map(([k, v]) => [k, v.value])), tags: n.tags }));
    },
  },
  {
    name: 'update_note', description: 'Update a note\'s fields and/or replace its tags.',
    inputSchema: S({ note_id: int('Note id'), fields: { type: 'object' }, tags: { type: 'array', items: { type: 'string' } } }, ['note_id']),
    run: async ({ note_id, fields, tags }) => {
      if (fields) await JA.anki.call('updateNoteFields', { note: { id: note_id, fields } });
      if (tags) {
        const [n] = await JA.anki.call('notesInfo', { notes: [note_id] });
        if (n && n.tags.length) await JA.anki.call('removeTags', { notes: [note_id], tags: n.tags.join(' ') });
        if (tags.length) await JA.anki.call('addTags', { notes: [note_id], tags: tags.join(' ') });
      }
      return 'updated';
    },
  },
  {
    name: 'delete_notes', description: 'Permanently delete notes and their cards. Always confirm with the user first.',
    inputSchema: S({ note_ids: { type: 'array', items: { type: 'integer' } } }, ['note_ids']),
    run: async ({ note_ids }) => { await JA.anki.call('deleteNotes', { notes: note_ids }); return `deleted ${note_ids.length} notes`; },
  },
  { name: 'reviews_today', description: 'Number of cards reviewed today.', inputSchema: S({}), run: () => JA.anki.call('getNumCardsReviewedToday') },
  {
    name: 'struggling_cards', description: 'Cards the user keeps forgetting (3+ lapses), hardest first.',
    inputSchema: S({ deck: str('Limit to a deck'), limit: int('Max cards', 30) }),
    run: async ({ deck, limit = 30 }) => {
      const ids = await JA.anki.call('findCards', { query: 'prop:lapses>=3' + (deck ? ` "deck:${deck}"` : '') });
      if (!ids.length) return [];
      const cards = (await JA.anki.call('cardsInfo', { cards: ids })).sort((a, b) => (b.lapses || 0) - (a.lapses || 0)).slice(0, limit);
      return cards.map(c => ({ card_id: c.cardId, note_id: c.note, deck: c.deckName, lapses: c.lapses, fields: Object.fromEntries(Object.entries(c.fields).map(([k, v]) => [k, v.value])) }));
    },
  },
  { name: 'sync', description: 'Sync Anki with AnkiWeb.', inputSchema: S({}), run: async () => { await JA.anki.call('sync'); return 'synced'; } },
];
const BY_NAME = Object.fromEntries(TOOLS.map(t => [t.name, t]));

// ---------------- MCP JSON-RPC over stdio ----------------
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = result => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: (params && params.protocolVersion) || '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'anki-jp', version: VERSION },
          instructions: 'Anki + Japanese tools. The jp_* tools share settings, known words and saved sentences with the user\'s "JP Reader for Anki" Firefox extension. Anki must be open.',
        });
      case 'notifications/initialized': case 'notifications/cancelled': return;
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = BY_NAME[params && params.name];
        if (!tool) return fail(-32602, 'Unknown tool: ' + (params && params.name));
        try {
          const out = await tool.run((params && params.arguments) || {});
          return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] });
        } catch (e) {
          return reply({ content: [{ type: 'text', text: 'Error: ' + (e.message || String(e)) }], isError: true });
        }
      }
      default:
        if (method && method.startsWith('notifications/')) return;
        return fail(-32601, 'Method not found: ' + method);
    }
  } catch (e) { return fail(-32603, e.message || String(e)); }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    (Array.isArray(msg) ? msg : [msg]).forEach(m => handle(m));
  }
});
process.stdin.on('end', () => process.exit(0));

dataReady = loadData().catch(e => { notes.push('Data load failed: ' + e.message); log('data load failed:', e.message); });
log(`started v${VERSION}, data folder: ${DATA_DIR}`);
