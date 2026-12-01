# JP Reader for iPhone Safari

## Build (on the Mac, about 5 minutes)
1. Unzip this folder anywhere.
2. Double-click **build-ios.command** (first time: right-click → Open). Type your bundle ID the first time
   (any reverse-domain name, e.g. `com.olisett.jpreader`; it's remembered).
3. Xcode opens. Plug in the iPhone, pick it at the top, and under **Signing & Capabilities** choose your Team
   for both targets ("JP Reader" and "JP Reader Extension"). Press **▶**.
4. On the iPhone: **Settings → Apps → Safari → Extensions → JP Reader** → turn it on and allow **All Websites**.

Updating: build again the same way. Your words, settings and the link with Firefox stay.

## New in 1.11.0
- **Seen words**: a word you look up turns purple-dashed everywhere until you add it to Anki, with a "seen N× in the last 30 days" counter.
- **Hold Shift to look up** (Settings): instant popup for the word under the mouse.
- **AI check** only removes a highlight when it can point to the real word in the sentence, and has a Keep button.

## 1.10.0
- **Your words by frequency** (Settings): typical rank of the words you know, and how much of each frequency band you know. Books, videos and the subtitle panel show the typical word rank of what you read or watch.
- **Scan pages** (in the JP Reader app on the phone): photograph a paper book, the text is read with OCR and becomes a book you can tap.

## Earlier
- **Better parsing**: speaker names like （めぐみん） at the start of a line are skipped, います/ます are read as grammar
  (not 在す / 鱒), katakana words like キレイ or ヒイイッ aren't cut up, and names ending in ん stay whole.
- **Jimaku subtitles**: in the subtitle panel, **🔎 Jimaku** finds Japanese subtitles for the video by the page title
  and episode. Add your free API key (jimaku.cc → Account) in the extension's Settings; with
  "load automatically" on, opening the panel on an episode page fetches them by itself.
- **Subtitle look**: **Aa Look** in the panel — size, height, background, colour, outline, serif font, top or bottom.
  Applies on every site, also in fullscreen.
- AI word check and OCR settings are shared with the other apps.
