/* "Your words by frequency" card (Firefox, Safari and phone settings): how common the words you know are. */
(() => {
  const box = document.getElementById('freqstats');
  if (!box) return;
  const rk = n => (n ? '#' + n.toLocaleString() : '–');
  const short = n => (n >= 1000 ? (n % 1000 ? (n / 1000).toFixed(1) : n / 1000) + 'k' : String(n));
  async function render() {
    let p;
    try { p = await bg('freqProfile'); } catch (e) { say(box, e.message, 'bad'); return; }
    if (!p) { box.replaceChildren(h('p', { class: 'hint' }, 'Needs the dictionary and a frequency list (see Words & data). Checking again in a moment…')); setTimeout(render, 4000); return; }
    if (!p.words) { box.replaceChildren(h('p', { class: 'hint' }, 'No known words yet. Sync from Anki or mark words as known, then come back.')); return; }
    const stat = (big, label) => h('div', { class: 'fs-stat' }, h('b', null, big), h('span', null, label));
    const rows = p.bands.filter(b => b.total).map(b => {
      const v = (b.known / b.total) * 100;
      return h('div', { class: 'fs-band', title: `${b.known.toLocaleString()} of ${b.total.toLocaleString()} words ranked ${b.from.toLocaleString()}–${b.to.toLocaleString()}` },
        h('span', { class: 'fs-lab' }, `${short(b.from - 1 || 1)}–${short(b.to)}`.replace(/^1–/, '1–')),
        h('div', { class: 'fs-meter' }, h('i', { style: { width: v + '%', background: v >= 75 ? 'var(--green)' : v >= 40 ? '#f5a524' : 'var(--red)' } })),
        h('span', { class: 'fs-pct' }, Math.round(v) + '%'));
    });
    box.replaceChildren(
      h('p', { class: 'hint' }, `How common the words you know are, by the ${p.list || 'frequency'} list (rank 1 is the most common word in Japanese). Books, videos and the page panel show the same numbers for what you're reading or watching, so you can compare.`),
      h('div', { class: 'fs-stats' },
        stat(rk(p.median), 'typical (median) rank of your words'),
        stat(rk(p.mean), 'average rank'),
        stat(p.solidTo ? rk(p.solidTo) : '–', 'you know most words up to'),
        stat(p.words.toLocaleString(), 'known words with a rank')),
      h('h3', { style: { margin: '16px 0 8px' } }, 'Share of each frequency band you know'),
      ...rows);
  }
  render();
})();
