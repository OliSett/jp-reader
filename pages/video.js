/* Video player with Japanese subtitles highlighted by what you know. */
const $ = id => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), transcript = $('transcript');
// iPhone's file picker doesn't know .srt/.ass, so a type filter greys them out: accept any file and check it ourselves
if (JA.platform === 'web' || /iPhone|iPad|iPod/.test(navigator.userAgent)) $('sfile').removeAttribute('accept');
let cues = [], cueEls = [], cur = -1, offset = 0, autoPause = false, pausedAt = -1, showSubs = true;
let videoName = '', subName = '', userScrollAt = 0;

async function loadState() {
  const { videoState } = await browser.storage.local.get('videoState');
  return videoState || {};
}
async function saveState(patch) {
  const all = await loadState();
  all[videoName || subName] = { ...(all[videoName || subName] || {}), ...patch, at: Date.now() };
  // keep the 50 most recent
  const keys = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
  for (const k of keys.slice(50)) delete all[k];
  await browser.storage.local.set({ videoState: all });
}

$('vfile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(f);
  videoName = f.name;
  $('empty').style.display = 'none';
  showNames();
  const st = (await loadState())[videoName];
  if (st) {
    if (st.offset) setOffset(st.offset);
    video.addEventListener('loadedmetadata', () => { if (st.t && st.t < video.duration - 5) video.currentTime = st.t; }, { once: true });
  }
  if (!cues.length || autoSubs) autoJimaku(f.name);
  video.addEventListener('error', () => {
    $('empty').style.display = '';
    $('empty').textContent = `This browser can't play “${f.name}”. MKV and some codecs aren't supported — convert to MP4 (H.264/AAC), e.g. with HandBrake or ffmpeg.`;
  }, { once: true });
};

$('sfile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  const buf = await f.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('�')) { try { text = new TextDecoder('shift_jis').decode(buf); } catch { /* keep utf-8 */ } }
  if (f.type.startsWith('video/') || f.type.startsWith('image/') || /\.(mp4|mkv|mov|webm|m4v|jpe?g|png|heic)$/i.test(f.name)) {
    $('cov').textContent = `“${f.name}” isn't a subtitle file. Choose an .srt, .vtt or .ass file.`;
    return;
  }
  await useSubs(text, f.name);
};

async function useSubs(text, name) {
  const parsed = JA.subs.parse(text, name);
  if (!parsed.length) { $('cov').textContent = `No subtitle lines found in “${name}”. Is it an .srt, .vtt or .ass file?`; return false; }
  cues = parsed;
  subName = name;
  showNames();
  buildTranscript();
  updateTrack();
  const st = (await loadState())[videoName || subName];
  if (st && st.offset && !videoName) setOffset(st.offset);
  return true;
}

function showNames() { $('names').textContent = [videoName, subName].filter(Boolean).join(' + '); document.title = (videoName || subName || 'Video') + ' — JP Reader'; }

function buildTranscript() {
  if (window.__jar) window.__jar.clearPage();
  transcript.replaceChildren(...cues.map((c, i) => {
    const el = h('div', { class: 'cue', dataset: { i: String(i) } },
      h('span', { class: 'tm', title: 'Jump here', onclick: () => { video.currentTime = c.start + offset + 0.01; play(); } }, JA.subs.fmt(c.start)),
      h('div', { class: 'tx' }, c.text));
    return el;
  }));
  cueEls = [...transcript.children];
  cur = -1;
  $('cov').textContent = `${cues.length} lines · checking words…`;
  if (window.__jar) window.__jar.parsePage(transcript).then(updateCoverage);
}

/** Episode coverage and i+1 lines (exactly one word you don't know). */
function updateCoverage() {
  if (!window.__jar) return;
    let tot = 0, known = 0, i1 = 0;
  for (const el of cueEls) {
    const r = window.__jar.lineStats(el);
    tot += r.tot; known += r.known;
    el.classList.toggle('i1', r.i1);
    if (r.i1) i1++;
  }
  $('cov').textContent = tot ? `Episode: ${Math.round((known / tot) * 100)}% of words known · ${i1} lines with exactly one new word (marked i+1)` : `${cues.length} lines`;
}

function setOffset(v) {
  offset = Math.round(v * 100) / 100;
  $('offset').textContent = `sync ${offset >= 0 ? '+' : ''}${offset.toFixed(2)}s`;
  saveState({ offset });
  clearTimeout(setOffset.t); setOffset.t = setTimeout(updateTrack, 600);
  tick(true);
}

function showCue(i) {
  if (i === cur) return;
  if (cur >= 0 && cueEls[cur]) cueEls[cur].classList.remove('now');
  cur = i;
  if (i < 0) { overlay.replaceChildren(); return; }
  const el = cueEls[i];
  el.classList.add('now');
  if (Date.now() - userScrollAt > 4000) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  // the overlay shows a copy of the highlighted transcript line
  const line = h('div', { class: 'line' });
  line.append(...[...el.querySelector('.tx').childNodes].map(n => n.cloneNode(true)));
  overlay.replaceChildren(line);
}

function tick(force) {
  if (!cues.length) return;
  const t = video.currentTime - offset;
  const i = JA.subs.at(cues, t);
  // auto-pause only when playback runs past the end of the line (not after jumping somewhere)
  if (autoPause && !video.paused && cur >= 0 && pausedAt !== cur && Date.now() - seekAt > 400
      && t >= cues[cur].end - 0.08 && t - cues[cur].end < 0.6 && (i !== cur)) {
    pausedAt = cur;
    video.pause();
    video.currentTime = cues[cur].end + offset - 0.05;
    return;
  }
  if (force || i !== cur) showCue(i);
}
video.addEventListener('timeupdate', () => tick());
let seekAt = 0;
video.addEventListener('seeking', () => { seekAt = Date.now(); });
video.addEventListener('seeked', () => { pausedAt = -1; seekAt = Date.now(); tick(true); });
let raf = 0;
const loop = () => { tick(); if (!video.paused) raf = requestAnimationFrame(loop); };
video.addEventListener('play', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); });
let saveT = 0;
video.addEventListener('timeupdate', () => { if (Date.now() - saveT > 5000 && videoName) { saveT = Date.now(); saveState({ t: video.currentTime }); } });
transcript.addEventListener('wheel', () => { userScrollAt = Date.now(); }, { passive: true });
transcript.addEventListener('touchmove', () => { userScrollAt = Date.now(); }, { passive: true });

// pause when you reach for a word in the subtitle
overlay.addEventListener('pointerdown', () => { if (!video.paused) video.pause(); });
overlay.addEventListener('mouseover', e => { if (e.target.closest('.jar-w') && !video.paused) video.pause(); });

const play = () => { const r = video.play(); if (r && r.catch) r.catch(() => {}); };

function seekCue(d) {
  if (!cues.length) return;
  const t = video.currentTime - offset;
  let i = JA.subs.at(cues, t);
  if (i < 0) { i = cues.findIndex(c => c.start > t); if (d < 0) i = (i < 0 ? cues.length : i) - 1; else if (i < 0) return; else i -= 1; }
  const n = Math.max(0, Math.min(cues.length - 1, i + d));
  pausedAt = -1;
  video.currentTime = cues[n].start + offset + 0.01;
  play();
}
function replay() { if (cur >= 0) { pausedAt = -1; video.currentTime = cues[cur].start + offset + 0.01; play(); } else seekCue(0); }

$('offMinus').onclick = () => setOffset(offset - 0.25);
$('offPlus').onclick = () => setOffset(offset + 0.25);
$('auto').onclick = () => { autoPause = !autoPause; $('auto').textContent = `Auto-pause: ${autoPause ? 'on' : 'off'}`; $('auto').classList.toggle('g', !autoPause); };
$('subsBtn').onclick = () => { showSubs = !showSubs; overlay.classList.toggle('hidden', !showSubs); $('subsBtn').textContent = `Subs: ${showSubs ? 'on' : 'off'}`; };
// ---------- full screen that keeps our subtitles ----------
// Real full screen where the browser allows it on an element (desktop, Android); otherwise (iPhone) the page
// fills the screen itself and the app hides its tab bar. iPhone's own video full screen gets the lines as a track.
function setFs(on) {
  document.body.classList.toggle('fs', on);
  try { if (window.parent !== window) window.parent.postMessage({ type: 'jar-fs', on }, '*'); } catch { /* not in the app */ }
  tick(true);
}
$('full').onclick = () => {
  if (document.fullscreenElement) { document.exitFullscreen(); return; }
  if (document.body.classList.contains('fs')) { setFs(false); return; }
  const m = document.querySelector('.main');
  setFs(true);
  if (m.requestFullscreen) m.requestFullscreen().catch(() => { /* the page-filling mode stays */ });
};
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('fs')) setFs(false); });
$('fsExit').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else setFs(false); };
$('fsSide').onclick = () => $('sideBtn').click();
$('sideBtn').onclick = () => {
  const off = !document.body.classList.contains('noside');
  document.body.classList.toggle('noside', off);
  try { localStorage.setItem('jarNoSide', off ? '1' : ''); } catch { /* storage off */ }
};
try { if (localStorage.getItem('jarNoSide')) document.body.classList.add('noside'); } catch { /* storage off */ }

// iPhone's native full-screen player can't show our overlay: give it the lines as a subtitle track
let trackUrl = '';
function updateTrack() {
  for (const t of video.querySelectorAll('track')) t.remove();
  if (trackUrl) URL.revokeObjectURL(trackUrl);
  if (!cues.length) return;
  const ts = x => { x = Math.max(0, x); const h = Math.floor(x / 3600), m = Math.floor(x / 60) % 60, sec = (x % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec}`; };
  const vtt = 'WEBVTT\n\n' + cues.map(c => `${ts(c.start + offset)} --> ${ts(c.end + offset)}\n${c.text}`).join('\n\n');
  trackUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
  const tr = h('track', { kind: 'subtitles', srclang: 'ja', label: '日本語', src: trackUrl });
  video.appendChild(tr);
  setTimeout(() => { if (video.textTracks[0]) video.textTracks[0].mode = 'hidden'; }, 0);
}
video.addEventListener('webkitbeginfullscreen', () => { if (video.textTracks[0]) video.textTracks[0].mode = 'showing'; });
video.addEventListener('webkitendfullscreen', () => { if (video.textTracks[0]) video.textTracks[0].mode = 'hidden'; });

// i+1 frequency range (shared with the subtitle panel on other sites, via Settings)
(async () => {
  try {
    const st = await bg('getState');
    $('i1lo').value = st.settings.i1MinRank || '';
    $('i1hi').value = st.settings.i1MaxRank || '';
  } catch { /* background not ready */ }
  const save = async () => {
    await bg('saveSettings', { settings: { i1MinRank: Math.max(0, parseInt($('i1lo').value, 10) || 0), i1MaxRank: Math.max(0, parseInt($('i1hi').value, 10) || 0) } });
    if (window.__jar && window.__jar.reloadSettings) window.__jar.reloadSettings();
  };
  $('i1lo').onchange = save; $('i1hi').onchange = save;
})();
window.addEventListener('jar-settings', () => updateCoverage());

// playback speed: tap to cycle, [ and ] step down/up; remembered between videos
const SPEEDS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
let speed = 1;
try { speed = parseFloat(localStorage.getItem('jarSpeed')) || 1; } catch { /* storage off */ }
function setSpeed(v) {
  speed = Math.max(0.25, Math.min(3, Math.round(v * 100) / 100));
  video.playbackRate = speed; video.defaultPlaybackRate = speed;
  $('speed').textContent = `Speed ${speed}×`;
  $('speed').classList.toggle('g', speed === 1);
  try { localStorage.setItem('jarSpeed', String(speed)); } catch { /* storage off */ }
}
const stepSpeed = d => { const i = SPEEDS.findIndex(x => x >= speed - 0.001); setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? SPEEDS.length - 1 : i) + d))]); };
$('speed').onclick = () => { const i = [0.5, 0.75, 1, 1.25, 1.5].findIndex(x => x > speed + 0.001); setSpeed(i < 0 ? 0.5 : [0.5, 0.75, 1, 1.25, 1.5][i]); };
video.addEventListener('loadedmetadata', () => { video.playbackRate = speed; });
setSpeed(speed);

document.addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); video.paused ? play() : video.pause(); }
  else if (k === 'arrowleft') { e.preventDefault(); seekCue(-1); }
  else if (k === 'arrowright') { e.preventDefault(); seekCue(1); }
  else if (k === 'r') replay();
  else if (k === 'a') $('auto').click();
  else if (k === 's') $('subsBtn').click();
  else if (k === 'z') setOffset(offset - 0.1);
  else if (k === 'x') setOffset(offset + 0.1);
  else if (k === '[') stepSpeed(-1);
  else if (k === ']') stepSpeed(1);
  else if (k === 'escape' && document.body.classList.contains('fs')) setFs(false);
});

// cards made here say which video and when
window.__jarSource = el => {
  const c = el && el.closest ? el.closest('.cue') : null;
  const i = c ? +c.dataset.i : cur;
  return `${videoName || subName}${i >= 0 && cues[i] ? ' ' + JA.subs.fmt(cues[i].start) : ''}`;
};
window.__jarAfterStatus = updateCoverage;


// ---------- Japanese subtitles from Jimaku ----------
let autoSubs = false; // the current subtitles came from Jimaku automatically (so the next episode may replace them)
/** "[Group] Some Anime - 03 (1080p).mkv" → { title: "Some Anime", ep: 3 } */
function guessEpisode(name) {
  let n = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[\[(【][^\])】]*[\])】]/g, ' ').replace(/[_.]/g, ' ');
  let ep = null;
  const m = n.match(/(?:\bS\d+\s*E|\bE(?:P|p)?\.?\s*|第|#|\s-\s*)(\d{1,4})(?:話|v\d)?\b/) || n.match(/\s(\d{1,3})(?:v\d)?\s*$/);
  if (m) { ep = parseInt(m[1], 10); n = n.slice(0, m.index); }
  const title = n.replace(/\b(1080p|720p|480p|2160p|x26[45]|hevc|aac|flac|web(-dl)?|bd(rip)?|multi.?subs?)\b/ig, ' ').replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim();
  return { title, ep };
}
const SUB_RE = /\.(srt|ass|ssa|vtt)$/i;
/** Turn a downloaded Jimaku file into subtitle text: plain subtitle files, or the matching file inside a zip. */
async function jimakuText(file, ep) {
  const r = await bg('jimaku', { op: 'download', url: file.url, name: file.name });
  if (r.text !== undefined) return { text: r.text, name: file.name };
  if (r.zip) {
    const files = await JA.archive.unzip(Uint8Array.from(atob(r.zip), c => c.charCodeAt(0)), n => SUB_RE.test(n));
    const names = files.map(f => f.name).sort();
    const pick = (ep !== null && names.find(n => guessEpisode(n.split('/').pop()).ep === ep)) || names[0];
    if (!pick) throw new Error('No subtitle file inside that archive.');
    const buf = files.find(f => f.name === pick).data;
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('\ufffd')) { try { text = new TextDecoder('shift_jis').decode(buf); } catch { /* keep */ } }
    return { text, name: pick.split('/').pop() };
  }
  throw new Error('Could not read that file.');
}
function bestFile(files, ep) {
  const subs = files.filter(f => SUB_RE.test(f.name) || /\.zip$/i.test(f.name));
  const forEp = ep === null ? subs : subs.filter(f => guessEpisode(f.name).ep === ep);
  const pool = forEp.length ? forEp : (ep === null ? subs : []);
  const rank = f => (/\.srt$/i.test(f.name) ? 0 : /\.(ass|ssa)$/i.test(f.name) ? 1 : /\.vtt$/i.test(f.name) ? 2 : 3);
  return pool.sort((a, b) => rank(a) - rank(b))[0] || null;
}
/** Opening a video: if there are no subtitles yet, fetch them from Jimaku by the file name. */
async function autoJimaku(fileName) {
  let st; try { st = await bg('getState'); } catch { return; }
  if (!st.settings.jimakuKey || st.settings.jimakuAuto === false) return;
  const { title, ep } = guessEpisode(fileName);
  if (!title) return;
  $('cov').textContent = `Looking for subtitles on Jimaku: ${title}${ep !== null ? ' #' + ep : ''}…`;
  try {
    const entries = await bg('jimaku', { op: 'search', query: title });
    if (!entries.length) { $('cov').textContent = `Jimaku has no match for “${title}”. Tap 🔎 Jimaku to search yourself.`; return; }
    const files = await bg('jimaku', { op: 'files', id: entries[0].id, episode: ep });
    const f = bestFile(files, ep);
    if (!f) { $('cov').textContent = `Found “${entries[0].name}” on Jimaku, but no file for episode ${ep}. Tap 🔎 Jimaku to choose.`; return; }
    const sub = await jimakuText(f, ep);
    if (await useSubs(sub.text, sub.name)) { autoSubs = true; JA_toast(`Subtitles from Jimaku: ${entries[0].japanese_name || entries[0].name} — ${sub.name}`); }
  } catch (e) { $('cov').textContent = 'Jimaku: ' + e.message; }
}
const JA_toast = t => { try { window.parent.JA_WEB.toast(t); } catch { $('cov').textContent = t; } };

const jd = $('jimakuDlg');
let jEntries = [];
$('jimakuBtn').onclick = async () => {
  const g = guessEpisode(videoName || subName || '');
  if (!$('jq').value) $('jq').value = g.title;
  if (!$('jep').value && g.ep !== null) $('jep').value = g.ep;
  $('jback').hidden = true;
  jd.showModal();
  let st; try { st = await bg('getState'); } catch { st = { settings: {} }; }
  if (!st.settings.jimakuKey) {
    $('jmsg').replaceChildren('Jimaku needs a free API key: sign in at ', h('a', { href: 'https://jimaku.cc/login', target: '_blank' }, 'jimaku.cc'), ', open Account → API key, and paste it here.');
    const k = h('input', { type: 'text', placeholder: 'Jimaku API key', style: { flex: 1 } });
    $('jlist').replaceChildren(h('div', { class: 'row', style: { padding: '8px' } }, k, h('button', { class: 'btn', onclick: async () => { await bg('saveSettings', { settings: { jimakuKey: k.value.trim() } }); $('jmsg').textContent = 'Saved.'; jSearch(); } }, 'Save')));
    return;
  }
  if ($('jq').value) jSearch();
};
$('jclose').onclick = () => jd.close();
$('jgo').onclick = () => jSearch();
$('jq').onkeydown = e => { if (e.key === 'Enter') jSearch(); };
$('jback').onclick = () => { $('jback').hidden = true; showEntries(); };
async function jSearch() {
  const q = $('jq').value.trim();
  if (!q) return;
  $('jmsg').textContent = 'Searching…'; $('jlist').replaceChildren();
  try { jEntries = await bg('jimaku', { op: 'search', query: q }); showEntries(); } catch (e) { $('jmsg').textContent = e.message; }
}
function showEntries() {
  $('jmsg').textContent = jEntries.length ? `${jEntries.length} result${jEntries.length === 1 ? '' : 's'} — pick the show` : 'Nothing found. Try the Japanese or the English title.';
  $('jlist').replaceChildren(...jEntries.map(e => h('div', { class: 'it', onclick: () => showFiles(e) },
    h('div', null, e.japanese_name || e.name, h('small', null, [e.english_name, e.name].filter(Boolean).join(' · '))))));
}
async function showFiles(e) {
  const ep = $('jep').value === '' ? null : parseInt($('jep').value, 10);
  $('jmsg').textContent = 'Loading files…'; $('jlist').replaceChildren(); $('jback').hidden = false;
  try {
    let files = await bg('jimaku', { op: 'files', id: e.id, episode: ep });
    if (!files.length && ep !== null) files = await bg('jimaku', { op: 'files', id: e.id });
    files = files.filter(f => SUB_RE.test(f.name) || /\.zip$/i.test(f.name));
    $('jmsg').textContent = files.length ? `${e.japanese_name || e.name}: ${files.length} file${files.length === 1 ? '' : 's'}` : 'No subtitle files in this entry.';
    $('jlist').replaceChildren(...files.map(f => h('div', { class: 'it', onclick: async () => {
      $('jmsg').textContent = 'Downloading ' + f.name + '…';
      try {
        const sub = await jimakuText(f, ep);
        if (await useSubs(sub.text, sub.name)) { autoSubs = false; jd.close(); }
      } catch (err) { $('jmsg').textContent = err.message; }
    } }, h('div', null, f.name, h('small', null, f.size ? (f.size / 1024).toFixed(0) + ' KB' : '')))));
  } catch (err) { $('jmsg').textContent = err.message; }
}

// ---------- subtitle look ----------
const STYLE_DEFAULT = { size: 100, pos: 12, color: '#ffffff', bg: 62, font: 'sans', outline: false };
let subStyle = { ...STYLE_DEFAULT };
try { subStyle = { ...STYLE_DEFAULT, ...JSON.parse(localStorage.getItem('jarSubStyle') || '{}') }; } catch { /* storage off */ }
function applyStyle() {
  const r = document.documentElement.style;
  r.setProperty('--subscale', String(subStyle.size / 100));
  r.setProperty('--subpos', subStyle.pos + '%');
  r.setProperty('--subcolor', subStyle.color);
  r.setProperty('--subbg', String(subStyle.bg / 100));
  overlay.classList.toggle('serif', subStyle.font === 'serif');
  overlay.classList.toggle('outline', !!subStyle.outline);
  $('stSize').value = subStyle.size; $('stSizeV').textContent = subStyle.size + '%';
  $('stPos').value = subStyle.pos; $('stPosV').textContent = subStyle.pos + '%';
  $('stColor').value = subStyle.color;
  $('stBg').value = subStyle.bg; $('stBgV').textContent = subStyle.bg + '%';
  $('stFont').value = subStyle.font; $('stOutline').checked = !!subStyle.outline;
  try { localStorage.setItem('jarSubStyle', JSON.stringify(subStyle)); } catch { /* storage off */ }
}
for (const [id, key, conv] of [['stSize', 'size', Number], ['stPos', 'pos', Number], ['stColor', 'color', String], ['stBg', 'bg', Number], ['stFont', 'font', String]]) $(id).oninput = () => { subStyle[key] = conv($(id).value); applyStyle(); };
$('stOutline').onchange = () => { subStyle.outline = $('stOutline').checked; applyStyle(); };
$('stReset').onclick = () => { subStyle = { ...STYLE_DEFAULT }; applyStyle(); };
$('styleBtn').onclick = () => $('styleDlg').showModal();
$('stClose').onclick = () => $('styleDlg').close();
applyStyle();
// show a sample line while adjusting, if nothing is on screen
$('styleBtn').addEventListener('click', () => { if (!overlay.children.length) overlay.replaceChildren(h('div', { class: 'line' }, '字幕のサンプルです。')); });
$('styleDlg').addEventListener('close', () => { tick(true); if (cur < 0) overlay.replaceChildren(); });

// ---------- pick several lines and add their new words ----------
const selected = new Set();
function updateSel() {
  $('selCount').textContent = selected.size ? `${selected.size} line${selected.size === 1 ? '' : 's'} selected` : 'Tap lines to select them';
  $('selAdd').disabled = !selected.size;
}
$('selBtn').onclick = () => {
  const on = !document.body.classList.contains('selecting');
  document.body.classList.toggle('selecting', on);
  $('selBtn').textContent = on ? 'Done' : 'Select lines';
  if (!on) { selected.clear(); cueEls.forEach(el => el.classList.remove('sel')); }
  updateSel();
};
transcript.addEventListener('click', e => {
  if (!document.body.classList.contains('selecting')) return;
  const el = e.target.closest('.cue');
  if (!el || e.target.closest('.tm')) return;
  e.preventDefault(); e.stopPropagation();
  const i = +el.dataset.i;
  if (selected.has(i)) selected.delete(i); else selected.add(i);
  el.classList.toggle('sel', selected.has(i));
  updateSel();
}, true);
$('selAll').onclick = () => {
  cueEls.forEach((el, i) => { if (el.classList.contains('i1')) { selected.add(i); el.classList.add('sel'); } });
  updateSel();
};
let addItems = [];
$('selAdd').onclick = () => {
  const seen = new Set();
  addItems = [];
  for (const i of [...selected].sort((a, b) => a - b)) {
    for (const it of window.__jar.itemsIn(cueEls[i].querySelector('.tx'))) {
      if (seen.has(it.key)) continue;
      seen.add(it.key);
      it.source = `${videoName || subName} ${JA.subs.fmt(cues[i].start)}`;
      addItems.push({ ...it, on: true });
    }
  }
  $('addTitle').textContent = `${addItems.length} new word${addItems.length === 1 ? '' : 's'} in ${selected.size} line${selected.size === 1 ? '' : 's'}`;
  renderAdd();
  $('addMsg').textContent = '';
  $('addDlg').showModal();
};
function renderAdd() {
  $('addList').replaceChildren(...addItems.map(it => {
    const cb = h('input', { type: 'checkbox', checked: it.on, onchange: () => { it.on = cb.checked; countAdd(); } });
    return h('label', { class: 'it' }, cb, h('div', null, h('b', null, it.word), it.reading ? `（${it.reading}）` : '', ' — ', String(it.meaning || '').slice(0, 80),
      h('small', null, (it.f ? `#${it.f.toLocaleString()} · ` : '') + it.sentence)));
  }));
  countAdd();
}
function countAdd() { const n = addItems.filter(i => i.on).length; $('addGo').textContent = `Add ${n} card${n === 1 ? '' : 's'}`; $('addGo').disabled = !n; }
$('addNone').onclick = () => { addItems.forEach(i => { i.on = false; }); renderAdd(); };
$('addAllW').onclick = () => { addItems.forEach(i => { i.on = true; }); renderAdd(); };
$('addCancel').onclick = () => $('addDlg').close();
$('addGo').onclick = async () => {
  const items = addItems.filter(i => i.on).map(({ on, f, ...it }) => it);
  $('addGo').disabled = true; $('addMsg').textContent = `Adding ${items.length}…`;
  try {
    const r = await window.__jar.addItems(items);
    $('addMsg').textContent = r.queued ? `Sent ${r.added} card${r.added === 1 ? '' : 's'} to Anki — they're added when Firefox next syncs.` : `Added ${r.added} card${r.added === 1 ? '' : 's'} to Anki.`;
    if (r.failed && r.failed.length) $('addMsg').textContent += ` ${r.failed.length} skipped (${[...new Set(r.failed.map(f => f.reason))].join(', ')}).`;
    setTimeout(() => { $('addDlg').close(); $('selBtn').click(); updateCoverage(); }, 1400);
  } catch (e) { $('addMsg').textContent = e.message; $('addGo').disabled = false; }
};


// ---------- your own video library: Jellyfin ----------
const JF_DEVICE = (() => { try { let d = localStorage.getItem('jarJfDevice'); if (!d) { d = Math.random().toString(36).slice(2); localStorage.setItem('jarJfDevice', d); } return d; } catch { return 'jp-reader'; } })();
let jf = null;
try { jf = JSON.parse(localStorage.getItem('jarJellyfin') || 'null'); } catch { /* storage off */ }
const jfAuth = token => `MediaBrowser Client="JP Reader", Device="Browser", DeviceId="${JF_DEVICE}", Version="1.0"${token ? `, Token="${token}"` : ''}`;
async function jfGet(path) {
  let res;
  try { res = await fetch(jf.url + path, { headers: { 'X-Emby-Authorization': jfAuth(jf.token) } }); }
  catch { throw new Error("Couldn't reach the Jellyfin server."); }
  if (res.status === 401) { jf = null; localStorage.removeItem('jarJellyfin'); throw new Error('Signed out — sign in again.'); }
  if (!res.ok) throw new Error(`Jellyfin answered ${res.status}`);
  return res.json();
}
const libStack = [];
$('libBtn').onclick = () => { $('libDlg').showModal(); libStack.length = 0; jf ? libOpen(null) : libShowLogin(); };
$('libClose').onclick = () => $('libDlg').close();
$('libBack').onclick = () => { libStack.pop(); const p = libStack.pop(); libOpen(p || null); };
$('libOut').onclick = () => { jf = null; try { localStorage.removeItem('jarJellyfin'); } catch { /* */ } libShowLogin(); };
function libShowLogin() {
  $('libLogin').hidden = false; $('libList').replaceChildren(); $('libBack').hidden = true; $('libOut').hidden = true; $('libMsg').textContent = '';
}
$('jfLogin').onclick = async () => {
  const url = $('jfUrl').value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) { $('libMsg').textContent = 'Enter the full address, starting with https://'; return; }
  $('libMsg').textContent = 'Signing in…';
  try {
    const res = await fetch(url + '/Users/AuthenticateByName', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': jfAuth() }, body: JSON.stringify({ Username: $('jfUser').value, Pw: $('jfPass').value }) });
    if (!res.ok) throw new Error(res.status === 401 ? 'Wrong user name or password.' : `Jellyfin answered ${res.status}`);
    const j = await res.json();
    jf = { url, token: j.AccessToken, user: j.User.Id };
    try { localStorage.setItem('jarJellyfin', JSON.stringify(jf)); } catch { /* */ }
    $('jfPass').value = '';
    libOpen(null);
  } catch (e) { $('libMsg').textContent = e.message === 'Failed to fetch' ? "Couldn't reach the server (address, or it doesn't allow this app)." : e.message; }
};
async function libOpen(item) {
  $('libLogin').hidden = true; $('libOut').hidden = false;
  libStack.push(item);
  $('libBack').hidden = libStack.length < 2;
  $('libMsg').textContent = 'Loading…'; $('libList').replaceChildren();
  try {
    const r = item
      ? await jfGet(`/Users/${jf.user}/Items?ParentId=${item.Id}&SortBy=ParentIndexNumber,IndexNumber,SortName&Fields=Overview&Limit=500`)
      : await jfGet(`/Users/${jf.user}/Views`);
    const items = r.Items || [];
    $('libTitle').textContent = item ? item.Name : 'Video library (Jellyfin)';
    $('libMsg').textContent = items.length ? '' : 'Nothing here.';
    $('libList').replaceChildren(...items.map(it => {
      const playable = it.MediaType === 'Video' || ['Episode', 'Movie', 'Video'].includes(it.Type);
      const label = it.Type === 'Episode' ? `${it.IndexNumber != null ? it.IndexNumber + '. ' : ''}${it.Name}` : it.Name;
      return h('div', { class: 'it', onclick: () => (playable ? jfPlay(it) : libOpen(it)) },
        h('div', null, (playable ? '▶ ' : '📁 ') + label, h('small', null, [it.ProductionYear, it.Type === 'Episode' && it.SeriesName].filter(Boolean).join(' · '))));
    }));
  } catch (e) { $('libMsg').textContent = e.message; }
}
async function jfPlay(it) {
  $('libMsg').textContent = 'Starting…';
  const q = `api_key=${jf.token}&MediaSourceId=${it.Id}&DeviceId=${JF_DEVICE}`;
  // iPhone/Safari play HLS natively; elsewhere ask Jellyfin for an MP4 stream (it converts if it must)
  const hls = video.canPlayType('application/vnd.apple.mpegurl');
  video.src = hls
    ? `${jf.url}/Videos/${it.Id}/master.m3u8?${q}&VideoCodec=h264&AudioCodec=aac&TranscodingMaxAudioChannels=2&SegmentContainer=ts`
    : `${jf.url}/Videos/${it.Id}/stream.mp4?${q}&Static=false&VideoCodec=h264&AudioCodec=aac&AudioChannels=2`;
  videoName = it.Type === 'Episode' && it.SeriesName ? `${it.SeriesName} - ${String(it.IndexNumber || '').padStart(2, '0')}` : it.Name;
  $('empty').style.display = 'none';
  showNames();
  $('libDlg').close();
  cues = []; transcript.replaceChildren(); overlay.replaceChildren();
  const st = (await loadState())[videoName];
  if (st && st.offset) setOffset(st.offset);
  // Japanese subtitles inside the episode, if any; otherwise Jimaku
  try {
    const info = await jfGet(`/Users/${jf.user}/Items/${it.Id}`);
    const src = (info.MediaSources || [])[0];
    const sub = src && (src.MediaStreams || []).find(m => m.Type === 'Subtitle' && /^(jpn|ja|jap)$/i.test(m.Language || '') && m.IsTextSubtitleStream !== false);
    if (sub) {
      const res = await fetch(`${jf.url}/Videos/${it.Id}/${src.Id}/Subtitles/${sub.Index}/0/Stream.srt?api_key=${jf.token}`);
      if (res.ok && await useSubs(await res.text(), `${videoName}.srt`)) { autoSubs = true; return; }
    }
  } catch { /* fall back to Jimaku */ }
  autoJimaku(videoName);
}
