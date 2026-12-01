/* Your own subtitles on any website's video: an overlay over the video (works in fullscreen)
 * and a side panel with the highlighted transcript. The video may sit inside an embedded player
 * (iframe): the overlay then runs in that frame and the side panel in the page, talking through
 * the background script. */
(() => {
  if (window.__jarSubsLoaded || !window.__jar) return;
  window.__jarSubsLoaded = true;
  const J = window.__jar;
  const h = J.h;
  const send = J.send;
  const fmt = JA.subs.fmt;
  const relay = (to, msg) => send({ type: 'subsRelay', to, msg }).catch(() => {});

  // ================= video side (frame that holds the video) =================
  const V = { video: null, cues: [], offset: 0, auto: false, show: true, cur: -1, pausedAt: -1, seekAt: 0, ov: null, line: null, timer: null, title: '' };

  // subtitle look, shared by every site (Settings → the "Aa" button in the subtitle panel)
  const STYLE0 = { size: 100, pos: 10, color: '#ffffff', bg: 66, serif: false, outline: false, top: false };
  V.style = { ...STYLE0 };
  function applyStyle() {
    if (!V.ov) return;
    const st = V.style;
    V.ov.style.setProperty('--jar-sc', String((+st.size || 100) / 100));
    V.ov.style.setProperty('--jar-col', st.color || '#fff');
    V.ov.style.setProperty('--jar-bg', String(Math.max(0, Math.min(100, +st.bg)) / 100));
    V.ov.classList.toggle('jar-serif', !!st.serif);
    V.ov.classList.toggle('jar-outline', !!st.outline);
    V.ov.classList.toggle('jar-top', !!st.top);
    place();
  }
  browser.storage.local.get('subStyle').then(r => { V.style = { ...STYLE0, ...(r.subStyle || {}) }; applyStyle(); }).catch(() => {});
  browser.storage.onChanged.addListener(ch => { if (ch.subStyle) { V.style = { ...STYLE0, ...(ch.subStyle.newValue || {}) }; applyStyle(); } });

  function allVideos(root = document, out = []) {
    for (const v of root.querySelectorAll('video')) out.push(v);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) allVideos(el.shadowRoot, out);
    return out;
  }
  function bestVideo() {
    let best = null, area = 0;
    for (const v of allVideos()) {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (r.width >= 160 && r.height >= 90 && a > area) { best = v; area = a; }
    }
    return { video: best, area };
  }

  function overlay() {
    if (V.ov) return V.ov;
    if (!document.getElementById('jar-subov-style')) {
      const st = document.createElement('style');
      st.id = 'jar-subov-style';
      st.textContent = `
        #jar-subov{position:fixed;z-index:2147483646;pointer-events:none;display:flex;justify-content:center;align-items:flex-end;box-sizing:border-box;padding:0 4%;margin:0;border:0}
        #jar-subov .jar-line{pointer-events:auto;display:inline-block;max-width:100%;box-sizing:border-box;background:rgba(0,0,0,var(--jar-bg,.66));color:var(--jar-col,#fff);border-radius:8px;padding:.25em .7em;
          font:600 calc(var(--jar-fs,26px) * var(--jar-sc,1))/1.45 "Hiragino Sans","Yu Gothic UI","Meiryo","Noto Sans JP",sans-serif;text-shadow:0 1px 2px #000;white-space:pre-wrap;text-align:center;letter-spacing:.02em}
        #jar-subov.jar-serif .jar-line{font-family:"Hiragino Mincho ProN","Yu Mincho","Noto Serif JP",serif}
        #jar-subov.jar-outline .jar-line{text-shadow:-2px -2px 0 #000,2px -2px 0 #000,-2px 2px 0 #000,2px 2px 0 #000,0 2px 0 #000,0 -2px 0 #000,2px 0 0 #000,-2px 0 0 #000}
        #jar-subov.jar-top{align-items:flex-start}
        #jar-subov.off{display:none}`;
      (document.head || document.documentElement).appendChild(st);
    }
    const ov = document.createElement('div');
    ov.id = 'jar-subov';
    ov.setAttribute('data-jar-own', '');
    const line = document.createElement('div');
    line.className = 'jar-line';
    ov.appendChild(line);
    // clicks on the subtitle must not pause/play the site's player; hovering a word pauses
    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) ov.addEventListener(ev, e => e.stopPropagation());
    ov.addEventListener('mouseover', e => { if (e.target.closest('.jar-w') && V.video && !V.video.paused) { V.video.pause(); V.hoverPaused = true; } });
    ov.addEventListener('pointerdown', e => { if (e.target.closest('.jar-w') && V.video && !V.video.paused) V.video.pause(); });
    V.ov = ov; V.line = line;
    applyStyle();
    place();
    return ov;
  }

  function place() {
    if (!V.ov) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME' ? fs : document.documentElement;
    if (V.ov.parentNode !== parent) parent.appendChild(V.ov);
    if (!V.video || !V.video.isConnected) { V.ov.style.display = 'none'; return; }
    const r = V.video.getBoundingClientRect();
    if (r.width < 100 || r.height < 60) { V.ov.style.display = 'none'; return; }
    V.ov.style.display = '';
    // position: % up from the bottom (0 = at the edge); "top" puts the line at the top of the picture
    const pos = Math.max(0, Math.min(80, +V.style.pos || 10)) / 100;
    if (V.style.top) Object.assign(V.ov.style, { left: r.left + 'px', width: r.width + 'px', top: (r.top + r.height * pos) + 'px', height: (r.height * (1 - pos)) + 'px' });
    else Object.assign(V.ov.style, { left: r.left + 'px', width: r.width + 'px', top: r.top + 'px', height: (r.height * (1 - pos)) + 'px' });
    V.ov.style.setProperty('--jar-fs', Math.round(Math.max(15, Math.min(46, r.height * 0.052))) + 'px');
  }

  async function showCue(i) {
    if (i === V.cur) return;
    V.cur = i;
    overlay();
    const text = i >= 0 ? V.cues[i].text : '';
    V.line.textContent = text;
    V.line.style.visibility = text ? 'visible' : 'hidden';
    if (text) {
      J.buildUI();
      const node = V.line.firstChild;
      try { await J.processNodes([node], { noCount: true }); } catch { /* keep plain text */ }
    }
  }

  function tick(force) {
    if (!V.video || !V.cues.length) return;
    const t = V.video.currentTime - V.offset;
    const i = JA.subs.at(V.cues, t);
    if (V.auto && !V.video.paused && V.cur >= 0 && V.pausedAt !== V.cur && Date.now() - V.seekAt > 400
        && t >= V.cues[V.cur].end - 0.08 && t - V.cues[V.cur].end < 0.6 && i !== V.cur) {
      V.pausedAt = V.cur;
      V.video.pause();
      return;
    }
    if (force || i !== V.cur) {
      showCue(i);
      relay(0, { type: 'jar-subs-time', idx: i, t: V.video.currentTime, paused: V.video.paused });
    }
  }

  function attachVideo() {
    const { video } = bestVideo();
    if (!video || video === V.video) return !!video;
    V.video = video;
    V.cur = -2;
    const on = (ev, f) => video.addEventListener(ev, f);
    on('timeupdate', () => tick());
    on('seeking', () => { V.seekAt = Date.now(); });
    on('seeked', () => { V.pausedAt = -1; V.seekAt = Date.now(); tick(true); });
    on('play', () => { V.hoverPaused = false; loop(); relay(0, { type: 'jar-subs-time', idx: V.cur, t: video.currentTime, paused: false }); });
    on('pause', () => relay(0, { type: 'jar-subs-time', idx: V.cur, t: video.currentTime, paused: true }));
    return true;
  }
  function loop() { tick(); place(); if (V.video && !V.video.paused) requestAnimationFrame(loop); }

  /** position:fixed is trapped by a transformed/clipped parent: lift those effects while the video is big. */
  function freeAncestors(el, on) {
    if (!document.getElementById('jar-bigc-style')) {
      const st = document.createElement('style'); st.id = 'jar-bigc-style';
      st.textContent = '[data-jar-bigc]{transform:none!important;filter:none!important;contain:none!important;perspective:none!important;will-change:auto!important;clip-path:none!important;backdrop-filter:none!important;overflow:visible!important}';
      (document.head || document.documentElement).appendChild(st);
    }
    for (const a of document.querySelectorAll('[data-jar-bigc]')) a.removeAttribute('data-jar-bigc');
    if (!on) return;
    for (let a = el && el.parentElement; a && a !== document.documentElement; a = a.parentElement) a.setAttribute('data-jar-bigc', '');
  }

  function startVideoSide() {
    attachVideo();
    overlay();
    clearInterval(V.timer);
    // follow layout changes, new players (next episode) and fullscreen
    V.timer = setInterval(() => { if (!V.video || !V.video.isConnected) attachVideo(); place(); }, 1000);
    // tell the page how big this player frame is, so "Big video" can stretch the right <iframe>
    if (!J.TOP && !(V.video && V.video.classList.contains('jar-big'))) relay(0, { type: 'jar-subs-fsize', w: innerWidth, h: innerHeight });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('fullscreenchange', () => setTimeout(place, 50));
  }

  function play() { if (V.video) { const p = V.video.play(); if (p && p.catch) p.catch(() => {}); } }
  function seekLine(d) {
    if (!V.video || !V.cues.length) return;
    const t = V.video.currentTime - V.offset;
    let i = JA.subs.at(V.cues, t);
    if (i < 0) { i = V.cues.findIndex(c => c.start > t); if (d < 0) i = (i < 0 ? V.cues.length : i) - 1; else if (i < 0) return; else i -= 1; }
    const n = Math.max(0, Math.min(V.cues.length - 1, i + d));
    V.pausedAt = -1;
    V.video.currentTime = V.cues[n].start + V.offset + 0.01;
    play();
  }

  function videoCommand(m) {
    switch (m.cmd) {
      case 'seek': if (V.video) { V.pausedAt = -1; V.video.currentTime = m.t + V.offset + 0.01; play(); } break;
      case 'prev': seekLine(-1); break;
      case 'next': seekLine(1); break;
      case 'replay': if (V.cur >= 0) { V.pausedAt = -1; V.video.currentTime = V.cues[V.cur].start + V.offset + 0.01; play(); } else seekLine(0); break;
      case 'playpause': if (V.video) (V.video.paused ? play() : V.video.pause()); break;
      case 'auto': V.auto = !!m.on; break;
      case 'rate': if (V.video) { V.video.playbackRate = m.rate; V.video.defaultPlaybackRate = m.rate; } break;
      case 'offset': V.offset = m.v; tick(true); break;
      case 'show': V.show = !!m.on; overlay().classList.toggle('off', !V.show); break;
      case 'big': {
        if (!document.getElementById('jar-big-style')) {
          const st = document.createElement('style'); st.id = 'jar-big-style';
          st.textContent = `video.jar-big{position:fixed!important;left:0!important;top:0!important;right:0!important;bottom:var(--jar-big-bottom,0px)!important;width:100vw!important;height:calc(100vh - var(--jar-big-bottom,0px))!important;max-width:none!important;max-height:none!important;margin:0!important;z-index:2147483640!important;background:#000!important;object-fit:contain!important;transform:none!important}
video.jar-big.jar-big-top{bottom:auto!important;height:min(calc(100vw / var(--jar-ar,1.7778)),calc(100vh - var(--jar-big-bottom,0px)))!important}`;
          (document.head || document.documentElement).appendChild(st);
        }
        const de = document.documentElement;
        de.style.setProperty('--jar-big-bottom', (J.TOP ? (m.reserve || 0) : 0) + 'px');
        if (V.video) {
          V.video.classList.toggle('jar-big', !!m.on);
          freeAncestors(V.video, !!m.on);
          // phone: the video sits at the top at its own height, so everything below is free for subtitles and the reader
          V.video.classList.toggle('jar-big-top', !!(m.on && m.top));
          const ar = V.video.videoWidth && V.video.videoHeight ? V.video.videoWidth / V.video.videoHeight : 16 / 9;
          de.style.setProperty('--jar-ar', String(ar));
          if (m.on && m.top && Math.abs(ar - (V.bigAr || 0)) > 0.01) { V.bigAr = ar; relay(0, { type: 'jar-subs-bigsize', ar }); }
          if (!V.arHooked) { V.arHooked = true; V.video.addEventListener('loadedmetadata', () => { if (V.video.classList.contains('jar-big-top')) videoCommand({ cmd: 'big', on: true, top: true, reserve: m.reserve }); }); }
        }
        setTimeout(place, 50);
        break;
      }
      case 'stop':
        if (V.video) { V.video.classList.remove('jar-big'); freeAncestors(null, false); }
        clearInterval(V.timer);
        if (V.ov) V.ov.remove();
        V.ov = null; V.cues = []; V.cur = -1;
        break;
    }
  }

  // ================= side panel (top page) =================
  const P = { el: null, list: null, cueEls: [], cues: [], videoFrame: null, offset: 0, auto: false, show: true, name: '', idx: -1, userScrollAt: 0 };
  const CSS = `
    #jar-subside{all:initial;position:fixed;top:0;right:0;bottom:0;width:360px;z-index:2147483645;display:flex;flex-direction:column;
      background:#1d1f23;color:#eee;font:14px/1.5 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif;box-shadow:-6px 0 24px rgba(0,0,0,.35)}
    #jar-subside *{box-sizing:border-box;font-family:inherit}
    #jar-subside.min{width:44px}
    #jar-subside.min .jsb-body,#jar-subside.min .jsb-hd .jsb-t{display:none}
    #jar-subside .jsb-hd{display:flex;align-items:center;gap:6px;padding:10px 10px;background:#26292f;border-bottom:1px solid #333}
    #jar-subside .jsb-t{font-weight:700;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #jar-subside button,#jar-subside label.jsb-b{all:unset;cursor:pointer;background:#2f333b;color:#e8e8ea;border:1px solid #3d424b;border-radius:7px;padding:4px 9px;font-size:12.5px;line-height:1.3;white-space:nowrap}
    #jar-subside button:hover,#jar-subside label.jsb-b:hover{background:#3c414b}
    #jar-subside .jsb-pri{background:#3e8ef7;border-color:#3e8ef7;color:#fff}
    #jar-subside .jsb-on{background:#2f6fd0;border-color:#2f6fd0}
    #jar-subside .jsb-body{flex:1;display:flex;flex-direction:column;min-height:0}
    #jar-subside .jsb-row{display:flex;flex-wrap:wrap;gap:5px;align-items:center;padding:8px 10px;border-bottom:1px solid #2c2f35}
    #jar-subside .jsb-info{padding:8px 12px;font-size:12px;color:#aab;border-bottom:1px solid #2c2f35}
    #jar-subside .jsb-list{flex:1;overflow:auto;padding:4px 0}
    #jar-subside .jsb-cue{display:grid;grid-template-columns:42px 1fr;gap:6px;padding:6px 12px;border-left:3px solid transparent;font-size:16.5px;line-height:1.6}
    #jar-subside .jsb-cue.now{background:#3e8ef71c;border-left-color:#3e8ef7}
    #jar-subside .jsb-tm{font-size:11.5px;color:#8b93a1;cursor:pointer;line-height:2.2}
    #jar-subside .jsb-tm:hover{color:#fff}
    #jar-subside .jsb-tx{white-space:pre-wrap;color:#eee}
    #jar-subside .jsb-cue.i1 .jsb-tx::after{content:" i+1";font-size:10px;color:#2fb26b;vertical-align:super}
    #jar-subside .jsb-empty{padding:24px 16px;color:#aab;font-size:13.5px;line-height:1.7}
    #jar-subside .jsb-drop{outline:2px dashed #3e8ef7;outline-offset:-6px}
    #jar-subside .jsb-off{color:#aab;font-size:12px;min-width:56px;text-align:center}
    #jar-subside.jsb-phone{top:auto;left:0;right:0;bottom:0;width:auto;height:44vh;border-radius:14px 14px 0 0;box-shadow:0 -6px 24px rgba(0,0,0,.4);padding-bottom:env(safe-area-inset-bottom)}
    #jar-subside.jsb-phone.min{width:auto;height:auto}
    #jar-subside.jsb-phone button,#jar-subside.jsb-phone label.jsb-b{padding:8px 11px;font-size:14px}
    #jar-subside.jsb-phone .jsb-cue{font-size:17px}
    #jar-subside .jsb-tool{flex:none;max-height:48%;overflow:auto;border-top:1px solid #333a;padding:8px 10px;display:flex;flex-direction:column;gap:7px;font-size:13px;color:#dde}
    #jar-subside .jsb-tool[hidden]{display:none}
    #jar-subside .jsb-tool label{display:flex;align-items:center;gap:8px}
    #jar-subside .jsb-tool label > span{min-width:74px;color:#aab}
    #jar-subside .jsb-tool input[type=range]{flex:1;min-width:0}
    #jar-subside .jsb-tool input[type=text],#jar-subside .jsb-tool input[type=number]{background:#111;color:#eee;border:1px solid #444;border-radius:6px;padding:5px 7px;font-size:14px;min-width:0}
    #jar-subside .jsb-jres{max-height:30vh;overflow:auto;display:flex;flex-direction:column;gap:4px}
    #jar-subside .jsb-jres button{text-align:left;white-space:normal}
    #jar-subside .jsb-jres small{color:#99a}
    #jar-subside .jsb-sw{display:flex;gap:5px;flex-wrap:wrap}
    #jar-subside .jsb-sw button{width:26px;height:26px;padding:0;border-radius:50%;border:2px solid #555}
    #jar-subside .jsb-sw button.jsb-on{border-color:#3e8ef7}`;

  function buildPanel() {
    if (P.el) { P.el.style.display = ''; return; }
    if (!document.getElementById('jar-subside-style')) {
      const st = document.createElement('style'); st.id = 'jar-subside-style'; st.textContent = CSS;
      (document.head || document.documentElement).appendChild(st);
    }
    const file = h('input', { type: 'file', accept: (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) ? null : '.srt,.vtt,.ass,.ssa,text/plain', style: { display: 'none' }, onchange: e => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; } });
    const btn = (label, title, cmd, cls) => h('button', { title, class: cls || null, onclick: cmd }, label);
    P.offEl = h('span', { class: 'jsb-off' }, 'sync 0.0s');
    P.autoBtn = btn('Auto-pause', 'Pause at the end of every line', () => setAuto(!P.auto));
    P.showBtn = btn('Overlay on', 'Show / hide subtitles over the video', () => setShow(!P.show), 'jsb-on');
    P.info = h('div', { class: 'jsb-info' }, 'Looking for the video…');
    P.list = h('div', { class: 'jsb-list' }, h('div', { class: 'jsb-empty' },
      'Press “Jimaku” to find Japanese subtitles for this video, or open a subtitle file (.srt, .vtt or .ass) — you can also drag it here.', h('br'), h('br'),
      'Subtitles appear over the video, also in fullscreen. Hover or tap a word for its meaning and to make a card. ',
      'If they are early or late, use −/+ to shift them.'));
    P.el = h('div', { id: 'jar-subside', 'data-jar-own': '' },
      h('div', { class: 'jsb-hd' },
        P.colBtn = h('button', { title: 'Collapse', onclick: () => { const m = P.el.classList.toggle('min'); P.colBtn.textContent = narrow() ? (m ? '\u25b4' : '\u25be') : (m ? '\u2039' : '\u203a'); if (!narrow()) J.panelOffset(m ? 44 : 360); if (P.fit) P.fit(); if (P.big) setBig(true); } }, narrow() ? '\u25be' : '\u203a'),
        h('span', { class: 'jsb-t' }, 'Subtitles'),
        h('label', { class: 'jsb-b jsb-pri', title: 'Open a subtitle file' }, 'Open file', file),
        btn('Close', 'Close subtitles', closePanel)),
      h('div', { class: 'jsb-body' },
        h('div', { class: 'jsb-row' },
          btn('Prev', 'Previous line', () => cmd('prev')), btn('Replay', 'Replay line', () => cmd('replay')), btn('Play', 'Play / pause', () => cmd('playpause')), btn('Next', 'Next line', () => cmd('next')),
          P.autoBtn, P.showBtn,
          P.speedBtn = btn('1×', 'Playback speed (tap to change)', () => setRate([0.5, 0.75, 1, 1.25, 1.5].find(x => x > (P.rate || 1) + 0.001) || 0.5))),
        h('div', { class: 'jsb-row' },
          btn('−', 'Subtitles earlier', () => setOffset(P.offset - 0.25)), P.offEl, btn('+', 'Subtitles later', () => setOffset(P.offset + 0.25)),
          btn('Find video', 'Search the page for the video again', () => send({ type: 'subsStart' })),
          P.bigBtn = btn('Big video', 'Make the video fill the screen, with your subtitles over it', () => setBig(!P.big)),
          P.jBtn = btn('Jimaku', 'Find Japanese subtitles for this video on jimaku.cc', () => toggleTool('j')),
          P.aaBtn = btn('Aa', 'Subtitle size, position, colour and font', () => toggleTool('aa'))),
        P.jEl = h('div', { class: 'jsb-tool', hidden: '' }),
        P.aaEl = h('div', { class: 'jsb-tool', hidden: '' }),
        P.info, P.list));
    // drag & drop a subtitle file
    P.el.addEventListener('dragover', e => { e.preventDefault(); P.el.classList.add('jsb-drop'); });
    P.el.addEventListener('dragleave', () => P.el.classList.remove('jsb-drop'));
    P.el.addEventListener('drop', e => { e.preventDefault(); P.el.classList.remove('jsb-drop'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
    P.list.addEventListener('wheel', () => { P.userScrollAt = Date.now(); }, { passive: true });
    if (narrow()) {
      P.el.classList.add('jsb-phone');
      const fit = () => {
        const z = phoneZoom();
        P.el.style.zoom = z > 1 ? String(z) : '';
        // big video sits at the top: the sheet takes all the space under it
        const below = P.big && P.bigAr ? Math.max(innerHeight * 0.3, innerHeight - innerWidth / P.bigAr) : innerHeight * 0.42;
        P.el.style.height = P.el.classList.contains('min') ? '' : Math.round(below / z) + 'px';
        // the Reader panel also stays below the video instead of covering it
        const ui = J.ui && J.ui();
        const pn = ui && ui.$('.panel');
        if (pn) pn.style.maxHeight = P.big && P.bigAr ? Math.round((below - 16) / (parseFloat(ui.host.style.zoom) || 1)) + 'px' : '';
      };
      fit();
      window.addEventListener('resize', fit);
      P.fit = fit;
    }
    document.documentElement.appendChild(P.el);
    J.buildUI();
    if (!narrow()) J.panelOffset(360);
    const ui = J.ui();
    if (ui) ui.$('.panel').classList.add('min'); // keep the word list folded so it doesn't cover the video
    window.__jarSource = el => {
      const c = el && el.closest ? el.closest('.jsb-cue') : null;
      const i = c ? +c.dataset.i : P.idx;
      return `${document.title}${i >= 0 && P.cues[i] ? ' ' + fmt(P.cues[i].start) : ''} — ${location.href}`;
    };
    window.__jarSeenKey = () => `subs:${location.href.split('#')[0]}:${P.name}`;
    window.__jarAfterStatus = updateCoverage;
  }

  // ---------- tools: Jimaku search and subtitle look ----------
  function toggleTool(which) {
    const el = which === 'j' ? P.jEl : P.aaEl, other = which === 'j' ? P.aaEl : P.jEl;
    other.hidden = true;
    el.hidden = !el.hidden;
    P.jBtn.classList.toggle('jsb-on', !P.jEl.hidden);
    P.aaBtn.classList.toggle('jsb-on', !P.aaEl.hidden);
    if (!el.hidden) (which === 'j' ? buildJimaku() : buildLook());
    if (P.fit) P.fit();
  }

  async function buildLook() {
    const { subStyle } = await browser.storage.local.get('subStyle');
    const st = { ...STYLE0, ...(subStyle || {}) };
    const save = patch => { Object.assign(st, patch); browser.storage.local.set({ subStyle: { ...st } }); };
    const range = (label, key, min, max, step, unit) => {
      const out = h('small', null, st[key] + unit);
      return h('label', null, h('span', null, label),
        h('input', { type: 'range', min, max, step, value: String(st[key]), oninput: e => { out.textContent = e.target.value + unit; save({ [key]: +e.target.value }); } }), out);
    };
    const colours = ['#ffffff', '#fff27a', '#9be7ff', '#b6ffb0', '#ffc4e1'];
    const sw = h('div', { class: 'jsb-sw' }, ...colours.map(c => h('button', { title: c, class: c === st.color ? 'jsb-on' : null, style: { background: c }, onclick: e => { for (const b of sw.children) b.classList.remove('jsb-on'); e.currentTarget.classList.add('jsb-on'); save({ color: c }); } })));
    const check = (label, key) => h('label', null, h('input', { type: 'checkbox', checked: !!st[key], onchange: e => save({ [key]: e.target.checked }) }), label);
    P.aaEl.replaceChildren(
      range('Size', 'size', 50, 200, 5, '%'),
      range('Height', 'pos', 0, 60, 1, '%'),
      range('Background', 'bg', 0, 100, 5, '%'),
      h('label', null, h('span', null, 'Colour'), sw),
      h('div', { class: 'jsb-row' }, check(' Outline', 'outline'), check(' Serif font', 'serif'), check(' At the top', 'top')),
      h('div', { class: 'jsb-row' }, btn2('Reset', () => { browser.storage.local.set({ subStyle: { ...STYLE0 } }); buildLook(); })));
  }
  const btn2 = (label, fn) => h('button', { onclick: fn }, label);

  /** What the page's own title says this video is ("Frieren Episode 3 - Crunchyroll"). */
  function pageEpisode() {
    const raw = (P.videoTitle || document.title || '').replace(/\s*[|｜–—-]\s*(Crunchyroll|Netflix|HIDIVE|YouTube|Prime Video|Disney\+|Animelon|Hulu|U-NEXT|ABEMA|dアニメストア|Amazon\.[a-z.]+)\b.*$/i, '');
    return JA.subs.guessEpisode(raw);
  }

  function buildJimaku(auto) {
    const g = pageEpisode();
    const q = h('input', { type: 'text', placeholder: 'Anime title', value: g.title || '', style: { flex: '1' } });
    const ep = h('input', { type: 'number', min: '0', placeholder: 'Ep', value: g.ep === null ? '' : String(g.ep), style: { width: '58px' } });
    const res = h('div', { class: 'jsb-jres' });
    const msg = t => res.replaceChildren(h('small', null, t));
    const epNum = () => (ep.value === '' ? null : parseInt(ep.value, 10));
    const loadEntry = async e => {
      msg(`Loading files for ${e.name}…`);
      try {
        const files = await send({ type: 'jimaku', op: 'files', id: e.id, episode: epNum() });
        const f = JA.subs.bestFile(files, epNum());
        if (!f) {
          if (!files.length) return msg('No files for that episode on Jimaku.');
          // nothing matched the episode: let the user pick
          return res.replaceChildren(...files.slice(0, 40).map(x => h('button', { onclick: () => loadFile2(x) }, x.name)));
        }
        await loadFile2(f);
      } catch (err) { msg(String(err.message || err)); }
    };
    const loadFile2 = async f => {
      msg(`Downloading ${f.name}…`);
      try {
        const r = await send({ type: 'jimaku', op: 'download', url: f.url, episode: epNum() });
        const name = r.name || f.name;
        if (!useText(r.text, name)) return msg(`No subtitle lines in ${name}.`);
        saveSubs({ name, text: r.text.slice(0, 1500000), offset: P.offset });
        msg(`Loaded ${name} from Jimaku.`);
        if (!auto) toggleTool('j');
      } catch (err) { msg(String(err.message || err)); }
    };
    const search = async () => {
      const query = q.value.trim();
      if (!query) return msg('Type the anime title.');
      msg('Searching Jimaku…');
      try {
        const list = await send({ type: 'jimaku', op: 'search', query });
        if (!list.length) return msg('Nothing found — try the Japanese or English title.');
        if (auto && epNum() !== null) return loadEntry(list[0]);
        res.replaceChildren(...list.map(e => h('button', { onclick: () => loadEntry(e) }, e.name, ' ',
          h('small', null, [e.english_name, e.japanese_name].filter(x => x && x !== e.name).join(' · ')))));
      } catch (err) { msg(String(err.message || err)); }
    };
    q.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
    P.jEl.replaceChildren(h('div', { class: 'jsb-row' }, q, ep, btn2('Search', search)), res);
    if (g.title) search();
  }

  /** Opening the panel with no subtitles: fetch them from Jimaku by the page title. */
  async function autoJimaku() {
    try {
      const { settings } = await browser.storage.local.get('settings');
      if (!settings || !settings.jimakuKey || settings.jimakuAuto === false) return;
      const g = pageEpisode();
      if (!g.title || g.ep === null || P.cues.length) return;
      P.jEl.hidden = false; P.jBtn.classList.add('jsb-on');
      buildJimaku(true);
      if (P.fit) P.fit();
    } catch { /* no Jimaku */ }
  }

  function closePanel() {
    if (P.videoFrame !== null) relay(P.videoFrame, { type: 'jar-subs-cmd', cmd: 'stop' });
    if (P.big) bigFrame(false);
    if (P.el) P.el.remove();
    P.el = null; P.cues = []; P.cueEls = [];
    J.panelOffset(0);
  }

  const cmd = (c, extra = {}) => { if (P.videoFrame !== null) relay(P.videoFrame, { type: 'jar-subs-cmd', cmd: c, ...extra }); };
  // a phone, even when the site shows its desktop layout (then the page is zoomed out: scale the panel back up)
  const narrow = () => innerWidth <= 700 || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 820);
  const phoneZoom = () => (narrow() && innerWidth > screen.width * 1.2 ? innerWidth / screen.width : 1);
  /** A player inside an <iframe>: the video can only fill its own frame, so the page stretches the iframe itself. */
  function bigFrame(on, reserve, top) {
    if (P.videoFrame === null || P.videoFrame === 0) return;
    if (!document.getElementById('jar-bigframe-style')) {
      const st = document.createElement('style'); st.id = 'jar-bigframe-style';
      st.textContent = `iframe.jar-big-frame{position:fixed!important;left:0!important;top:0!important;right:auto!important;bottom:auto!important;width:100vw!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;z-index:2147483640!important;background:#000!important;transform:none!important;height:calc(100vh - var(--jar-big-bottom,0px))!important}
iframe.jar-big-frame.jar-big-top{height:min(calc(100vw / var(--jar-ar,1.7778)),calc(100vh - var(--jar-big-bottom,0px)))!important}`;
      (document.head || document.documentElement).appendChild(st);
    }
    if (!P.bigIframe || !P.bigIframe.isConnected) {
      const fs = P.fsize || {};
      const all = [...document.querySelectorAll('iframe')].filter(f => !f.closest('[data-jar-own]'));
      const close = all.filter(f => fs.w && Math.abs(f.clientWidth - fs.w) <= 3 && Math.abs(f.clientHeight - fs.h) <= 3);
      const pool = close.length ? close : all;
      P.bigIframe = pool.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
    }
    const f = P.bigIframe;
    if (!f) return;
    const de = document.documentElement;
    de.style.setProperty('--jar-big-bottom', (reserve || 0) + 'px');
    if (P.bigAr) de.style.setProperty('--jar-ar', String(P.bigAr));
    f.classList.toggle('jar-big-frame', !!on);
    freeAncestors(f, !!on);
    f.classList.toggle('jar-big-top', !!(on && top));
    if (!on) P.bigIframe = null;
  }
  function setBig(on) {
    P.big = on;
    P.bigBtn.classList.toggle('jsb-on', on);
    P.bigBtn.textContent = on ? 'Normal size' : 'Big video';
    // on a phone the panel is a sheet at the bottom: the big video stops above it
    if (!on) P.bigAr = 0;
    if (P.fit) P.fit();
    const reserve = narrow() && P.el && !P.el.classList.contains('min') ? Math.round(P.el.getBoundingClientRect().height) : 0;
    bigFrame(on, reserve, narrow());
    cmd('big', { on, reserve, top: narrow() });
  }
  /** The video frame tells us the video's shape: size the sheet to the space under the video. */
  function onBigSize(m) {
    if (!P.el || !P.big || !narrow() || !(m.ar > 0)) return;
    P.bigAr = m.ar;
    if (P.fit) P.fit();
    const reserve = P.el.classList.contains('min') ? 0 : Math.round(P.el.getBoundingClientRect().height);
    bigFrame(true, reserve, true);
    cmd('big', { on: true, reserve, top: true });
  }
  function setRate(r) {
    P.rate = r;
    P.speedBtn.textContent = r + '×';
    P.speedBtn.classList.toggle('jsb-on', r !== 1);
    cmd('rate', { rate: r });
  }
  function setAuto(on) { P.auto = on; P.autoBtn.classList.toggle('jsb-on', on); cmd('auto', { on }); }
  function setShow(on) { P.show = on; P.showBtn.classList.toggle('jsb-on', on); P.showBtn.textContent = on ? 'Overlay on' : 'Overlay off'; cmd('show', { on }); }
  function setOffset(v) {
    P.offset = Math.round(v * 100) / 100;
    P.offEl.textContent = `sync ${P.offset >= 0 ? '+' : ''}${P.offset.toFixed(2)}s`;
    cmd('offset', { v: P.offset });
    saveSubs({ offset: P.offset });
  }

  const pageKey = () => location.origin + location.pathname + location.search;
  async function saveSubs(patch) {
    const { pageSubs } = await browser.storage.local.get('pageSubs');
    const all = pageSubs || {};
    all[pageKey()] = { ...(all[pageKey()] || {}), ...patch, at: Date.now() };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const k of keys.slice(20)) delete all[k];
    await browser.storage.local.set({ pageSubs: all });
  }

  async function loadFile(f) {
    const buf = await f.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) { try { text = new TextDecoder('shift_jis').decode(buf); } catch { /* keep utf-8 */ } }
    if (!useText(text, f.name)) return;
    saveSubs({ name: f.name, text: text.slice(0, 1500000), offset: P.offset });
  }

  function useText(text, name) {
    const cues = JA.subs.parse(text, name);
    if (!cues.length) { P.info.textContent = `No subtitle lines found in “${name}”. Choose an .srt, .vtt or .ass file.`; return false; }
    P.cues = cues; P.name = name; P.idx = -1;
    buildTranscript();
    sendCues();
    return true;
  }

  function sendCues() {
    if (P.videoFrame === null || !P.cues.length) return;
    relay(P.videoFrame, { type: 'jar-subs-cues', cues: P.cues, offset: P.offset, auto: P.auto, show: P.show, title: document.title });
  }

  async function buildTranscript() {
    P.list.replaceChildren(...P.cues.map((c, i) => h('div', { class: 'jsb-cue', dataset: { i: String(i) } },
      h('span', { class: 'jsb-tm', title: 'Play from here', onclick: () => cmd('seek', { t: c.start }) }, fmt(c.start)),
      h('div', { class: 'jsb-tx' }, c.text))));
    P.cueEls = [...P.list.children];
    P.info.textContent = `${P.name}: ${P.cues.length} lines · checking words…`;
    const nodes = P.cueEls.map(el => el.querySelector('.jsb-tx').firstChild).filter(Boolean);
    await J.processNodes(nodes);
    updateCoverage();
  }

  window.addEventListener('jar-settings', () => updateCoverage());
  function updateCoverage() {
    if (!P.el || !P.cueEls.length) return;
    let tot = 0, known = 0, i1 = 0;
    for (const el of P.cueEls) {
      const r = J.lineStats(el);
      tot += r.tot; known += r.known;
      el.classList.toggle('i1', r.i1);
      if (r.i1) i1++;
    }
    const where = P.videoFrame === null ? ' · no video found yet — start the video, then press “Find video”' : '';
    const ft = J.freqText ? J.freqText(J.freqStats(P.list)) : '';
    P.info.textContent = tot ? `${P.name}: ${Math.round((known / tot) * 100)}% of words known · ${i1} i+1 lines${ft ? ' · ' + ft : ''}${where}` : `${P.name}${where}`;
  }

  function onTime(m) {
    if (!P.el || m.idx === P.idx) return;
    if (P.idx >= 0 && P.cueEls[P.idx]) P.cueEls[P.idx].classList.remove('now');
    P.idx = m.idx;
    const el = P.cueEls[m.idx];
    if (el) {
      el.classList.add('now');
      if (Date.now() - P.userScrollAt > 4000) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  async function openPanel(videoFrame) {
    buildPanel();
    P.videoFrame = videoFrame;
    if (videoFrame === null) P.info.textContent = 'No video found on this page yet. Start playing it, then press “Find video”.';
    else if (!P.cues.length) {
      P.info.textContent = 'Video found. Open its subtitle file.';
      const { pageSubs } = await browser.storage.local.get('pageSubs');
      const saved = pageSubs && pageSubs[pageKey()];
      if (saved && saved.text) { P.offset = saved.offset || 0; setOffset(P.offset); useText(saved.text, saved.name || 'subtitles'); }
      else autoJimaku();
    } else { sendCues(); updateCoverage(); }
  }

  // ================= messages =================
  browser.runtime.onMessage.addListener(m => {
    if (!m || typeof m.type !== 'string' || !m.type.startsWith('jar-subs-')) return undefined;
    if (m.type === 'jar-subs-probe') {
      const { area } = bestVideo();
      if (area) send({ type: 'subsHasVideo', nonce: m.nonce, area }).catch(() => {});
    } else if (m.type === 'jar-subs-attach') startVideoSide();
    else if (m.type === 'jar-subs-cues') {
      if (!V.timer) startVideoSide();
      Object.assign(V, { cues: m.cues, offset: m.offset, auto: m.auto, show: m.show, cur: -2, title: m.title });
      overlay().classList.toggle('off', !V.show);
      if (!J.TOP) window.__jarSource = () => `${m.title}${V.cur >= 0 ? ' ' + fmt(V.cues[V.cur].start) : ''}`;
      tick(true);
    } else if (m.type === 'jar-subs-cmd') videoCommand(m);
    else if (m.type === 'jar-subs-sidebar' && J.TOP) openPanel(m.videoFrame);
    else if (m.type === 'jar-subs-time' && J.TOP) onTime(m);
    else if (m.type === 'jar-subs-bigsize' && J.TOP) onBigSize(m);
    else if (m.type === 'jar-subs-fsize' && J.TOP) P.fsize = { w: m.w, h: m.h };
    return undefined;
  });
})();
