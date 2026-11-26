# JP Reader for Anki (Firefox)

Colours Japanese words on any web page by what you know in Anki, lets you add cards in bulk,
and recommends anime, manga and novels at your level.

- **Red underline**: not in your Anki
- **Blue underline**: in Anki but not studied yet
- **Orange dotted**: learning (interval under 21 days, adjustable)
- **No mark**: known (mature card)

## Install (about 10 minutes, once)

### 1. Anki side
1. In Anki: **Tools → Add-ons → Get Add-ons**, paste `2055492159` (AnkiConnect), restart Anki.
2. Keep Anki open whenever you use the extension.

### 2. Load the extension into Firefox
Firefox only installs signed extensions permanently. You have two options:

**Quick test (removed when Firefox restarts):**
open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → choose `jp-reader-anki.xpi`.

**Permanent (free, recommended):** sign it privately through Mozilla:
1. Log in at <https://addons.mozilla.org/developers/> → **Submit a New Add-on**.
2. Choose **On your own** (unlisted: only you get it, no public listing).
3. Upload `jp-reader-anki.xpi`. Signing is automatic and usually takes a few minutes.
4. Download the signed `.xpi` and open it in Firefox to install.

(Firefox Developer Edition / Nightly can also install it unsigned after setting
`xpinstall.signatures.required` to `false` in `about:config`.)

### 3. Settings page (opens automatically after install)
1. **Connect**: Anki shows a pop-up asking to allow the extension. Click **Yes**.
2. **Pick your Japanese deck(s)**. Use **Show fields in these decks** if your word field isn't
   called Expression/Word/Vocab. Add its name to "Word field names".
3. **Import the dictionary**: download the newest `jmdict-eng-<version>.json.zip` from
   <https://github.com/scriptin/jmdict-simplified/releases> and choose it. This takes 20–60 s, once.
4. **Frequency list** (recommended): click *Download Jiten's frequency list*, or import any Yomitan
   frequency dictionary (.zip) or a CSV word list.
5. **Save & sync**.

## Use it

- **Highlight a page**: toolbar icon → *Highlight this page*, or **Alt+Shift+J**.
  Hover a word for reading and meaning, then **+ Anki**, **Known** or **Select**.
  Ctrl/Alt-click selects a word. The panel at the bottom right shows page coverage and lists
  every unknown word by frequency. Tick the ones you want, then **Add N to Anki**.
  New cards get the word, reading, meaning, the sentence it came from (word in bold) and the page as source.
- **Subtitles / reader apps**: highlighting keeps working as new text appears (asbplayer, ttsu, comment
  feeds). Add sites to "Highlight automatically" in Settings to skip the shortcut.
- **Frequency**: with a frequency list loaded, every word shows its rank (#1 = most common). Unknown
  words in the top 10,000 (adjustable) get a ★ and a thicker underline. In the panel, *Sort: most common*
  puts the most useful words first.
- **Sentence cards**: the front shows the word with its sentence underneath (the word highlighted); the back shows
  the reading, meaning and source. While you read, the extension saves the sentence each unknown word appeared in.
  Words you add later (from Bulk add or Recommendations) reuse that sentence. Cards that still have none get the tag
  `needs-sentence`, and Claude can write one through the connector.
- **What to learn next**: toolbar → *What to learn next* → "Most common words you don't know yet": your
  frequency list minus everything in Anki, with sentences you've already read.
- **Books (EPUB reader)**: toolbar → *Books*. Drop in .epub files (they stay on your computer). Each book shows
  how much of its running text you already know, how many new words get you to 90 / 95 / 98 %, per-chapter coverage,
  and its most frequent unknown words (one click sends them to Bulk add, with a sentence from the book).
  The reader highlights words like on any page, follows the book's vertical/horizontal layout (switch with 縦/横),
  remembers your place, and handles furigana.
- **Bulk add**: toolbar → *Bulk add*. Paste a chapter, subtitles or a word list, then pick and add.
- **Recommendations**: toolbar → *Recommendations* → choose media → **Scan titles** (1–3 min).
  You get:
  - titles in your target coverage range (about 90% is the usual sweet spot)
  - **Words that fill your gaps**: the unknown words that raise coverage across the most titles
    near your level, with a one-click route into Bulk add
  - **Words to learn first** for any single title

## Working with Claude

The companion **Anki + Japanese connector** for Claude Desktop shares this extension's settings, known words
and saved sentences through a file in Anki's media folder (`_jp_reader_shared.json`, synced on every
*Sync from Anki*). Claude can then list your next words, add sentence cards to the same deck, write
sentences for cards tagged `needs-sentence`, and check whether a text is at your level. See the connector's README.

## Notes

- Cards go to `Japanese` with an auto-created note type **JP Reader Vocab**
  (Word, Reading, Meaning, Sentence, Source). You can pick your own deck and note type in Settings and map the fields.
- "Mark known" is for words you know but don't want a card for. It's stored in the extension, not in Anki.
- Recommendations use the free public Jiten.moe API (data CC BY-SA 4.0). Coverage is estimated from each
  title's most frequent words, so treat it as a ranking. The real figure is usually a little lower.
- If recommendations come back empty, run **Settings → Diagnostics → Test Jiten API** and share the output.
  Jiten's API isn't versioned, so a field name may need adjusting.
- Dictionary: JMdict © EDRDG, used under its licence, via jmdict-simplified.
