var JA = globalThis.JA || (globalThis.JA = {});

JA.DEFAULTS = {
  ankiUrl: 'http://127.0.0.1:8765',
  ankiKey: '',
  decks: [],
  wordFields: ['Expression', 'Word', 'Vocab', 'VocabKanji', 'Kanji', 'Japanese', 'Front', 'Key'],
  readingFields: ['Reading', 'ExpressionReading', 'VocabFurigana', 'Furigana', 'Kana', 'Hiragana', 'WordReading'],
  matureDays: 21,
  suspended: 'known',          // known | learning | ignore
  countLearning: true,         // learning cards count toward coverage
  targetDeck: 'Japanese',
  noteType: 'JP Reader Vocab', // created automatically
  fieldMap: { Word: '', Reading: '', Meaning: '', Sentence: '', Source: '' },
  tags: ['jp-reader'],
  allowDuplicates: false,
  jimakuKey: '',               // Jimaku API key (Japanese anime subtitles)
  jimakuAuto: true,            // fetch subtitles from Jimaku when a video is opened
  aiKey: '',                   // Anthropic API key (stays on this device)
  aiModel: 'claude-haiku-5-5',
  ocrModel: '',                // model for reading manga pages ('' = same as aiModel)
  aiHover: true,               // AI meaning in context in the word popup
  lookupKey: 'Shift',          // hold this key to look up whatever word the mouse is over ('' = off)
  hoverPopup: true,            // also show the popup when just resting the mouse on a word
  trackSeen: true,             // words you look up are marked as seen everywhere until you mine them
  orderByFreq: true,
  i1MinRank: 0,                // i+1 lines: target word's frequency rank from (0 = any)
  i1MaxRank: 0,                // ... up to (0 = no limit)
  parenFurigana: true,         // 漢字（かんじ） shown as furigana           // new cards queued by frequency (hidden Freq field)
  pitchAccent: true,           // pitch-accent graph on cards
  wordAudio: true,             // audio of the word (not the sentence) on cards
  colors: { unknown: '#e5484d', new: '#3e8ef7', learning: '#f5a524', known: '#2fb26b', seen: '#9b6dff' },
  showKnown: false,
  freqStar: 10000,             // unknown words this common get a ★ and a thicker underline
  autoParse: [],               // URL fragments that parse automatically
  watchPage: true,             // parse new text as it appears (subtitles, infinite scroll)
  jitenKey: '',
  syncKey: '',                 // links this extension with the phone app
  recTypes: [1, 9, 4],         // anime, manga, novels
  recPerType: 50,
  recPages: 1,
  recLow: 88,
  recHigh: 95,
};

JA.APP_URL = 'https://__GH_USER__.github.io/jp-reader/'; // the phone app (filled in at deploy)

JA.loadSettings = async function () {
  const { settings } = await browser.storage.local.get('settings');
  return { ...JA.DEFAULTS, ...(settings || {}), colors: { ...JA.DEFAULTS.colors, ...((settings && settings.colors) || {}) } };
};

if (typeof module !== 'undefined') module.exports = JA;
