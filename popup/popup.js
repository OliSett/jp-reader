const $ = id => document.getElementById(id);

async function tab() { return (await browser.tabs.query({ active: true, currentWindow: true }))[0]; }

function safariLayout() {
  // iPhone: no Anki here; books, videos and word lists live in the JP Reader app
  for (const id of ['books', 'video', 'rec', 'bulk']) { const el = $(id); if (el) (el.closest('.two') || el).hidden = true; }
  $('toPhone').textContent = 'Send this page to my Books';
  $('sync').textContent = 'Sync with Firefox';
  $('sync').closest('.two').hidden = false; $('sync').hidden = false; $('opt').hidden = false;
  const k = document.querySelector('.k'); if (k) k.textContent = 'Tap a highlighted word for its meaning and to make a card.';
}

async function render() {
  let st;
  const SAFARI = /safari/.test(((browser.runtime.getManifest ? browser.runtime.getManifest() : {}).options_ui || {}).page || '');
  if (SAFARI) safariLayout();
  try { st = await bg('getState'); }
  catch (e) {
    $('s').replaceChildren(h('div', null, e.message), h('div', { class: 'hint' }, await bgDiag()));
    setTimeout(render, 2000); // Safari may still be starting it
    return;
  }
  const dot = cls => h('span', { class: cls }, '● ');
  const lines = [];
  lines.push(st.dict
    ? [dot('ok'), `Dictionary: ${st.dict.entries.toLocaleString()} entries`]
    : [dot('bad'), 'No dictionary — ', h('a', { href: '#', onclick: e => { e.preventDefault(); browser.runtime.openOptionsPage(); window.close(); } }, 'import JMdict')]);
  lines.push(st.freq ? [dot('ok'), `Frequency: ${st.freq.name}`] : [dot('warn'), 'No frequency list (Settings)']);
  if (st.platform === 'safari') {
    lines.length = 0;
    lines.push(st.dict ? [dot('ok'), `Dictionary ready`] : [dot('warn'), st.dataProgress || st.dataError || 'Getting the dictionary…']);
    lines.push(st.settings.syncKey ? (st.phone.error ? [dot('bad'), st.phone.error] : [dot('ok'), 'Linked with Firefox']) : [dot('bad'), 'Not linked — open Settings']);
  } else if (st.syncing) lines.push([dot('warn'), `Syncing Anki… ${st.syncProgress}%`]);
  else if (st.ankiOk && !st.ankiError) lines.push([dot('ok'), 'Anki connected']);
  else lines.push([dot('bad'), st.ankiError || 'Anki not connected']);
  if (st.enrich && st.enrich.running && st.enrich.total) lines.push([dot('warn'), `Updating cards (pitch, audio, frequency)… ${st.enrich.done}/${st.enrich.total}`]);
  const c = st.counts;
  lines.push(['Known ', h('b', null, String(c.known)), ' · Learning ', h('b', null, String(c.learning)), ' · New ', h('b', null, String(c.new)), st.manual ? ` · Marked ${st.manual}` : '']);
  if (st.lastSync) lines.push([h('span', { class: 'hint' }, `Last sync ${new Date(st.lastSync).toLocaleString()}`)]);
  $('s').replaceChildren(...lines.map(l => h('div', null, l)));
  bg('freqProfile').then(p => {
    if (!p || !p.words) return;
    const rk = n => '#' + n.toLocaleString();
    $('s').append(h('div', { title: 'Frequency rank: 1 is the most common word in Japanese' }, `Your words: typically ${rk(p.median)}${p.solidTo ? `, most known up to ${rk(p.solidTo)}` : ''}`));
  }).catch(() => {});
  $('toPhone').hidden = !(st.phone && st.phone.enabled);
  if (st.platform === 'safari') safariLayout();
  try {
    const t = await tab();
    const r = await browser.tabs.sendMessage(t.id, { type: 'jar-is-active' });
    $('parse').textContent = r && r.active ? 'Remove highlights' : 'Highlight this page';
  } catch { $('parse').disabled = true; $('parse').textContent = 'Can\'t run on this page'; }
}

$('parse').onclick = async () => { const t = await tab(); await browser.tabs.sendMessage(t.id, { type: 'jar-toggle' }); window.close(); };
$('video').onclick = () => { browser.tabs.create({ url: browser.runtime.getURL('pages/video.html') }); window.close(); };
$('pageSubs').onclick = async () => {
  try { const t = await tab(); await bg('subsStart', { tabId: t.id }); window.close(); }
  catch (e) { $('pageSubs').textContent = 'Can\'t run on this page'; $('pageSubs').disabled = true; }
};
$('toPhone').onclick = async () => {
  $('toPhone').disabled = true; $('toPhone').textContent = 'Sending…';
  try {
    const t = await tab();
    const page = await browser.tabs.sendMessage(t.id, { type: 'jar-page-text' });
    await bg('inboxAdd', { item: page });
    $('toPhone').textContent = 'Sent. It will be in Books on your phone';
  } catch (e) { $('toPhone').textContent = e.message; }
};
$('books').onclick = () => { browser.tabs.create({ url: browser.runtime.getURL('pages/reader.html') }); window.close(); };
$('rec').onclick = () => { browser.tabs.create({ url: browser.runtime.getURL('pages/recommend.html') }); window.close(); };
$('bulk').onclick = () => { browser.tabs.create({ url: browser.runtime.getURL('pages/bulk.html') }); window.close(); };
$('opt').onclick = () => { browser.runtime.openOptionsPage(); window.close(); };
$('sync').onclick = async () => {
  $('sync').disabled = true; $('sync').textContent = 'Syncing…';
  try { await bg('refreshAnki'); } catch (e) { /* shown in status */ }
  $('sync').disabled = false; $('sync').textContent = 'Sync from Anki';
  render();
};
render();
