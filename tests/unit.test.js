// Node unit tests for the extension's core libraries.
const assert = require('assert');
const path = require('path');
const http = require('http');
const L = p => require(path.join('/home/claude/src/lib', p));
['kana.js', 'deinflect.js', 'archive.js', 'dictionary.js', 'tokenizer.js', 'anki.js', 'jiten.js', 'recommend.js'].forEach(L);
const JA = globalThis.JA;

const W = (id, kanji, kana, gloss, pos, opts = {}) => ({
  id: String(id),
  kanji: kanji.map(t => ({ text: t, common: !!opts.common })),
  kana: kana.map(t => ({ text: t, common: !!opts.common })),
  sense: [{ partOfSpeech: pos, misc: opts.uk ? ['uk'] : [], gloss: gloss.map(g => ({ lang: 'eng', text: g })) }],
});
const jm = { version: 'test', words: [
  W(1, ['食べる'], ['たべる'], ['to eat'], ['v1', 'vt'], { common: true }),
  W(2, ['書く'], ['かく'], ['to write'], ['v5k', 'vt'], { common: true }),
  W(3, ['行く'], ['いく', 'ゆく'], ['to go'], ['v5k-s', 'vi'], { common: true }),
  W(4, ['猫'], ['ねこ'], ['cat'], ['n'], { common: true }),
  W(5, [], ['が'], ['subject marker'], ['prt'], { common: true }),
  W(6, ['勉強'], ['べんきょう'], ['study'], ['n', 'vs'], { common: true }),
  W(7, ['高い'], ['たかい'], ['high', 'expensive'], ['adj-i'], { common: true }),
  W(8, [], ['する'], ['to do'], ['vs-i'], { common: true }),
  W(9, ['日本語'], ['にほんご'], ['Japanese language'], ['n'], { common: true }),
  W(10, ['日本'], ['にほん'], ['Japan'], ['n'], { common: true }),
  W(11, ['見る'], ['みる'], ['to see'], ['v1'], { common: true }),
  W(12, [], ['は'], ['topic marker'], ['prt'], { common: true }),
  W(13, ['好き'], ['すき'], ['liked'], ['adj-na'], { common: true }),
  W(14, [], ['です'], ['be'], ['cop'], { common: true }),
  W(15, ['読む'], ['よむ'], ['to read'], ['v5m'], { common: true }),
  W(16, ['本'], ['ほん'], ['book'], ['n'], { common: true }),
  W(17, ['を'], ['を'], ['object marker'], ['prt'], { common: true }),
  W(18, ['来る'], ['くる'], ['to come'], ['vk'], { common: true }),
]};

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n    ', e.message); process.exitCode = 1; } };

(async () => {
  await t('cleanField strips html + furigana', () => {
    assert.strictEqual(JA.kana.cleanField('<b>食[た]べる</b>'), '食べる');
    assert.strictEqual(JA.kana.cleanField('<ruby>猫<rt>ねこ</rt></ruby>'), '猫');
    assert.strictEqual(JA.kana.cleanField('食べる・喰べる'), '食べる');
  });

  await t('deinflect common forms', () => {
    const has = (s, base) => JA.deinflect.deinflect(s).some(c => c.term === base);
    for (const [s, b] of [['食べなかった', '食べる'], ['書きました', '書く'], ['行って', '行く'], ['読んでいる', '読む'], ['高くない', '高い'],
      ['食べられる', '食べる'], ['書かせる', '書く'], ['勉強した', '勉強'], ['食べたかった', '食べる'], ['読んじゃった', '読む'], ['来ない', '来る'], ['見ていました', '見る']]) {
      assert.ok(has(s, b), `${s} -> ${b}`);
    }
    console.log('     rules:', JA.deinflect.ruleCount);
  });

  const c = JA.dict.compact(jm);
  const dict = new JA.dict.Dictionary(); dict.load(c);
  const know = new JA.Knowledge(dict);
  know.build([
    { word: '食べる', reading: 'たべる', status: JA.ST.KNOWN },
    { word: '猫', reading: '', status: JA.ST.LEARNING },
    { word: '日本語', reading: '', status: JA.ST.NEW },
    { word: 'ポケモン', reading: '', status: JA.ST.KNOWN }, // not in dictionary
  ]);

  await t('knowledge index', () => {
    assert.strictEqual(know.counts.unmatched, 1);
    assert.strictEqual(know.entryStatus.get(dict.byId.get('1')), JA.ST.KNOWN);
  });

  await t('tokenize sentence with statuses + particle skip', () => {
    const text = '猫が日本語の本を読んでいました。食べなかった。ポケモンを見る';
    const toks = JA.tokenizer.tokenize(text, know);
    const m = toks.filter(x => !x.skip).map(x => [x.surface, x.base, JA.ST_NAMES[x.status]]);
    console.log('    ', JSON.stringify(m));
    const find = s => m.find(x => x[0] === s);
    assert.deepStrictEqual(find('猫'), ['猫', '猫', 'learning']);
    assert.deepStrictEqual(find('日本語'), ['日本語', '日本語', 'new']);
    assert.deepStrictEqual(find('読んでいました'), ['読んでいました', '読む', 'unknown']);
    assert.deepStrictEqual(find('食べなかった'), ['食べなかった', '食べる', 'known']);
    assert.ok(find('ポケモン') && find('ポケモン')[2] === 'known');
    assert.ok(!m.find(x => x[0] === 'が'), 'particle skipped');
  });

  await t('suru-noun and unparsed kanji', () => {
    const toks = JA.tokenizer.tokenize('勉強しました。魑魅魍魎', know);
    assert.strictEqual(toks[0].surface, '勉強しました');
    assert.strictEqual(toks[0].base, '勉強');
    assert.ok(toks.some(x => x.unparsed && x.surface === '魑魅魍魎'));
  });

  await t('tokenizer speed (~30k chars)', () => {
    const text = '猫が日本語の本を読んでいました。昨日は高くない店で食べなかった。'.repeat(1000);
    const t0 = Date.now();
    const n = JA.tokenizer.tokenize(text, know).length;
    const ms = Date.now() - t0;
    console.log(`     ${text.length} chars -> ${n} tokens in ${ms} ms`);
    assert.ok(ms < 4000);
  });

  await t('zip import of jmdict-simplified', async () => {
    const fs = require('fs');
    const { execSync } = require('child_process');
    fs.writeFileSync('/tmp/jmdict-eng-test.json', JSON.stringify(jm));
    execSync('cd /tmp && rm -f jm.zip && python3 -c "import zipfile;z=zipfile.ZipFile(\'jm.zip\',\'w\',zipfile.ZIP_DEFLATED);z.write(\'jmdict-eng-test.json\');z.close()"');
    execSync('cd /tmp && rm -f jm.tgz && tar czf jm.tgz jmdict-eng-test.json');
    for (const f of ['/tmp/jm.zip', '/tmp/jm.tgz']) {
      const text = await JA.archive.readJsonText(fs.readFileSync(f), f);
      assert.strictEqual(JSON.parse(text).words.length, jm.words.length, f);
    }
  });

  await t('jiten tolerant parsing', () => {
    const decks = JA.jiten._findArray({ data: [{ deckId: 5, originalTitle: 'テスト', englishTitle: 'Test', mediaType: 1, difficulty: 2.5, characterCount: 9000 }], totalItems: 1 }).map(JA.jiten._normDeck);
    assert.strictEqual(decks[0].id, 5); assert.strictEqual(decks[0].title, 'テスト'); assert.strictEqual(decks[0].difficulty, 2.5);
    const w1 = JA.jiten._normWord({ wordId: 1, spelling: '食べる', reading: 'たべる', occurrences: 12, meanings: [{ meanings: ['to eat'] }] });
    assert.deepStrictEqual([w1.spelling, w1.reading, w1.occ, w1.meaning], ['食べる', 'たべる', 12, 'to eat']);
    const w2 = JA.jiten._normWord({ word: { mainSpelling: '猫', readings: [{ text: 'ねこ' }], definitions: ['cat'] }, frequencyInDeck: '4' });
    assert.deepStrictEqual([w2.spelling, w2.reading, w2.occ, w2.meaning], ['猫', 'ねこ', 4, 'cat']);
  });

  await t('recommendations + gap words', () => {
    const mk = (id, title, words) => ({ deck: { id, title }, words: words.map(([s, o]) => ({ spelling: s, occ: o })) });
    const scanned = [
      mk(1, 'Easy show', [['食べる', 90], ['猫', 5], ['書く', 5]]),
      mk(2, 'Sweet show', [['食べる', 80], ['猫', 10], ['読む', 6], ['書く', 4]]),
      mk(3, 'Hard show', [['食べる', 30], ['読む', 40], ['書く', 30]]),
    ];
    const r = JA.recommend.analyze(scanned, know, { low: 88, high: 95, countLearning: true });
    const cov = Object.fromEntries(r.titles.map(x => [x.deck.title, Math.round(x.coverage)]));
    console.log('     coverage', JSON.stringify(cov), 'gaps', r.gapList.map(g => g.word).join(','));
    assert.strictEqual(cov['Easy show'], 95);
    assert.strictEqual(r.recommended[0].deck.title, 'Sweet show');
    assert.strictEqual(r.gapList[0].word, '書く');
  });

  // ---- AnkiConnect mock ----
  const added = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => (b += d)); req.on('end', () => {
      const { action, params } = JSON.parse(b);
      const R = {
        requestPermission: { permission: 'granted', requireApikey: false, version: 6 },
        findCards: [1, 2, 3, 4],
        cardsInfo: [
          { cardId: 1, note: 10, queue: 2, type: 2, interval: 40, fields: { Expression: { value: '食[た]べる', order: 0 }, Reading: { value: 'たべる', order: 1 } } },
          { cardId: 2, note: 11, queue: 2, type: 2, interval: 3, fields: { Expression: { value: '<b>猫</b>', order: 0 } } },
          { cardId: 3, note: 12, queue: 0, type: 0, interval: 0, fields: { Expression: { value: '本', order: 0 } } },
          { cardId: 4, note: 13, queue: -1, type: 2, interval: 2, fields: { Front: { value: '読む', order: 0 } } },
        ],
        modelNames: ['Basic'], createModel: {}, createDeck: 1,
        canAddNotesWithErrorDetail: (params && params.notes || []).map(n => (n.fields.Word === '猫' ? { canAdd: false, error: 'duplicate' } : { canAdd: true })),
        addNotes: (params && params.notes || []).map((n, i) => { added.push(n); return 100 + i; }),
      }[action];
      res.end(JSON.stringify({ result: R === undefined ? null : R, error: R === undefined ? 'unsupported action' : null }));
    });
  }).listen(8798);
  JA.anki.configure({ url: 'http://127.0.0.1:8798' });

  await t('anki: read words with statuses', async () => {
    await JA.anki.requestPermission();
    const words = await JA.anki.readWords({ ...require('/home/claude/src/lib/settings.js').DEFAULTS, decks: ['日本語'] });
    const m = Object.fromEntries(words.map(w => [w.word, [JA.ST_NAMES[w.status], w.reading]]));
    console.log('    ', JSON.stringify(m));
    assert.deepStrictEqual(m['食べる'], ['known', 'たべる']);
    assert.strictEqual(m['猫'][0], 'learning');
    assert.strictEqual(m['本'][0], 'new');
    assert.strictEqual(m['読む'][0], 'known'); // suspended -> known by default
  });

  await t('anki: add cards (duplicate reported)', async () => {
    const r = await JA.anki.addCards([
      { word: '読む', reading: 'よむ', meaning: 'to read', sentence: '本を読んでいました', surface: '読んで', source: 'test' },
      { word: '猫', reading: 'ねこ', meaning: 'cat', sentence: '' },
    ], { targetDeck: 'JP', noteType: 'JP Reader Vocab', tags: ['jp-reader'] });
    assert.strictEqual(r.added, 1);
    assert.strictEqual(r.failed[0].reason, 'duplicate');
    assert.strictEqual(added[0].fields.Sentence, '本を<b>読んで</b>いました');
    assert.strictEqual(added[0].modelName, 'JP Reader Vocab');
  });

  srv.close();
  console.log(`\n${pass} passed`);
})();
