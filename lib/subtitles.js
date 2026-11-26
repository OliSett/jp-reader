/* SRT / WebVTT / ASS subtitle parsing. */
var JA = globalThis.JA || (globalThis.JA = {});

JA.subs = (() => {
  const t2s = t => {
    const m = t.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/);
    if (!m) return NaN;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000;
  };
  const clean = s => s
    .replace(/\{\\[^}]*\}/g, '')          // {\an8} ASS overrides inside SRT
    .replace(/<\/?[a-z][^>]*>/gi, '')     // <i>, <font …>
    .replace(/\\N/g, '\n')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
    .trim();

  function parseSrtVtt(text) {
    const cues = [];
    const blocks = text.replace(/\r/g, '').replace(/^﻿/, '').split(/\n{2,}/);
    for (const b of blocks) {
      const lines = b.split('\n');
      const ti = lines.findIndex(l => l.includes('-->'));
      if (ti < 0) continue;
      const [a, z] = lines[ti].split('-->');
      const start = t2s(a), end = t2s(z.split(/\s+/).filter(Boolean)[0] || '');
      const body = clean(lines.slice(ti + 1).join('\n'));
      if (!isNaN(start) && !isNaN(end) && body) cues.push({ start, end, text: body });
    }
    return cues;
  }

  function parseAss(text) {
    const cues = [];
    let fmt = null;
    for (const line of text.replace(/\r/g, '').split('\n')) {
      if (/^Format:/i.test(line) && !fmt) continue;
      if (/^\[Events\]/i.test(line)) { fmt = 'events'; continue; }
      if (fmt === 'events' && /^Format:/i.test(line)) { fmt = line.slice(7).split(',').map(s => s.trim().toLowerCase()); continue; }
      if (Array.isArray(fmt) && /^Dialogue:/i.test(line)) {
        const parts = line.slice(9).split(',');
        const rec = {};
        fmt.forEach((f, i) => { rec[f] = i === fmt.length - 1 ? parts.slice(i).join(',') : parts[i]; });
        const body = clean(rec.text || '');
        if (body) cues.push({ start: t2s(rec.start), end: t2s(rec.end), text: body });
      }
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  function parse(text, name = '') {
    const cues = /\.ass$|\.ssa$/i.test(name) || /^\[Script Info\]/m.test(text) ? parseAss(text) : parseSrtVtt(text);
    // merge exact duplicates (karaoke / signs repeated)
    return cues.filter((c, i) => !(i && c.text === cues[i - 1].text && Math.abs(c.start - cues[i - 1].start) < 0.05));
  }

  /** Index of the cue showing at time t (binary search), or -1. */
  function at(cues, t) {
    let lo = 0, hi = cues.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return best >= 0 && t <= cues[best].end ? best : -1;
  }

  const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60), ss = Math.floor(s % 60); return `${m}:${String(ss).padStart(2, '0')}`; };

  /** "[Group] Some Anime - 03 (1080p).mkv" → { title: "Some Anime", ep: 3 } */
  function guessEpisode(name) {
    let n = String(name || '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[\[(【][^\])】]*[\])】]/g, ' ').replace(/[_.]/g, ' ');
    let ep = null;
    const m = n.match(/(?:\bS\d+\s*E|\b(?:[Ee]pisode|EP|Ep|ep|E)\.?\s*|第|#|\s-\s*)(\d{1,4})(?:話|v\d)?\b/) || n.match(/\s(\d{1,3})(?:v\d)?\s*$/);
    if (m) { ep = parseInt(m[1], 10); n = n.slice(0, m.index); }
    const title = n.replace(/\b(1080p|720p|480p|2160p|x26[45]|hevc|aac|flac|web(-dl)?|bd(rip)?|multi.?subs?)\b/ig, ' ').replace(/\s+[-|–—:]\s*.*$/, m2 => (ep === null ? '' : m2)).replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim();
    return { title, ep };
  }

  /** Pick the subtitle file for this episode from a Jimaku file list (.srt first). */
  function bestFile(files, ep) {
    const subs = files.filter(f => /\.(srt|ass|ssa|vtt|zip)$/i.test(f.name));
    const forEp = ep === null || ep === undefined ? subs : subs.filter(f => guessEpisode(f.name).ep === ep);
    const pool = forEp.length ? forEp : (ep === null || ep === undefined ? subs : []);
    const rank = f => (/\.srt$/i.test(f.name) ? 0 : /\.(ass|ssa)$/i.test(f.name) ? 1 : /\.vtt$/i.test(f.name) ? 2 : 3);
    return pool.sort((a, b) => rank(a) - rank(b))[0] || null;
  }

  return { guessEpisode, bestFile, parse, at, fmt, t2s };
})();

if (typeof module !== 'undefined') module.exports = JA;
