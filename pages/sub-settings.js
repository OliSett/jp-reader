/* "Subtitles" settings card (Firefox and Safari settings pages): the Jimaku API key and the subtitle look.
 * The look is stored as `subStyle` in extension storage; the video overlay on every site follows it live. */
(() => {
  const box = document.getElementById('subs');
  if (!box) return;
  const STYLE0 = { size: 100, pos: 10, color: '#ffffff', bg: 66, serif: false, outline: false, top: false };
  const COLOURS = ['#ffffff', '#fff27a', '#9be7ff', '#b6ffb0', '#ffc4e1'];

  async function render() {
    let st;
    try { st = await bg('getState'); } catch { setTimeout(render, 2000); return; }
    const s = st.settings || {};
    const { subStyle } = await browser.storage.local.get('subStyle');
    const look = { ...STYLE0, ...(subStyle || {}) };

    // ---- Jimaku ----
    const jkey = h('input', { type: 'password', placeholder: 'Jimaku API key', value: s.jimakuKey || '', autocomplete: 'off' });
    const jauto = h('input', { type: 'checkbox', checked: s.jimakuAuto !== false });
    const jmsg = h('span', { class: 'status' });
    const jsave = async () => { await bg('saveSettings', { settings: { jimakuKey: jkey.value.trim(), jimakuAuto: jauto.checked } }); };
    const jtest = async () => {
      await jsave();
      if (!jkey.value.trim()) { jmsg.className = 'status bad'; jmsg.textContent = 'Enter your API key first.'; return; }
      jmsg.className = 'status'; jmsg.textContent = 'Testing…';
      try {
        const r = await bg('jimaku', { op: 'search', query: 'Kono Subarashii' });
        jmsg.className = 'status ok'; jmsg.textContent = `Key works. Found ${r.length} result${r.length === 1 ? '' : 's'} for the test search.`;
      } catch (e) { jmsg.className = 'status bad'; jmsg.textContent = e.message; }
    };

    // ---- look, with a live preview ----
    const line = h('div', { class: 'sp-line' }, '猫が日本語の本を読んでいました。');
    const prev = h('div', { class: 'sp-prev' }, line);
    const apply = () => {
      prev.style.setProperty('--sc', String(look.size / 100));
      prev.style.setProperty('--col', look.color);
      prev.style.setProperty('--bg', String(look.bg / 100));
      prev.style.setProperty('--pos', look.pos + '%');
      prev.classList.toggle('serif', look.serif);
      prev.classList.toggle('outline', look.outline);
      prev.classList.toggle('top', look.top);
    };
    const save = patch => { Object.assign(look, patch); apply(); browser.storage.local.set({ subStyle: { ...look } }); };
    const range = (label, key, min, max, step, unit) => {
      const out = h('span', { class: 'sp-val' }, look[key] + unit);
      return h('label', { class: 'sp-row' }, h('span', { class: 'sp-lab' }, label),
        h('input', { type: 'range', min, max, step, value: String(look[key]), oninput: e => { out.textContent = e.target.value + unit; save({ [key]: +e.target.value }); } }), out);
    };
    const sw = h('div', { class: 'sp-sw' });
    const custom = h('input', { type: 'color', value: look.color, title: 'Custom colour', oninput: e => { mark(null); save({ color: e.target.value }); } });
    const mark = c => { for (const b of sw.querySelectorAll('button')) b.classList.toggle('on', b.dataset.c === c); };
    for (const c of COLOURS) sw.append(h('button', { type: 'button', title: c, dataset: { c }, class: c === look.color ? 'on' : null, style: { background: c }, onclick: () => { mark(c); custom.value = c; save({ color: c }); } }));
    sw.append(custom);
    const check = (label, key) => h('label', { class: 'sp-chk' }, h('input', { type: 'checkbox', checked: !!look[key], onchange: e => save({ [key]: e.target.checked }) }), ' ' + label);
    apply();

    box.replaceChildren(
      h('h3', null, 'Jimaku subtitles'),
      h('p', { class: 'hint' }, 'Japanese subtitles for anime come from jimaku.cc. Sign in there, open Account and create an API key. Videos you open then get their subtitles automatically, matched by title and episode. The key stays in this browser and is not synced.'),
      h('label', { class: 'f' }, 'API key'), jkey,
      h('label', { class: 'sp-chk', style: { display: 'block', marginTop: '8px' } }, jauto, ' Load subtitles automatically when a video opens'),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: async () => { await jsave(); jmsg.className = 'status ok'; jmsg.textContent = 'Saved.'; } }, 'Save'),
        h('button', { class: 'btn g', onclick: jtest }, 'Test key'), jmsg),
      h('h3', { style: { marginTop: '22px' } }, 'Subtitle look'),
      h('p', { class: 'hint' }, 'Applies to the subtitles over videos on every site, also in fullscreen. Changes are saved as you make them.'),
      prev,
      range('Size', 'size', 50, 200, 5, '%'),
      range('Height', 'pos', 0, 60, 1, '%'),
      range('Background', 'bg', 0, 100, 5, '%'),
      h('div', { class: 'sp-row' }, h('span', { class: 'sp-lab' }, 'Colour'), sw),
      h('div', { class: 'row', style: { gap: '18px', marginTop: '6px' } }, check('Outline', 'outline'), check('Serif font', 'serif'), check('Show at the top', 'top')),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn g', onclick: () => { Object.assign(look, STYLE0); apply(); browser.storage.local.set({ subStyle: { ...look } }); render(); } }, 'Reset look')));
  }
  render();
})();
