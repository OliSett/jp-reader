// minimal Safari-extension stand-in: background and content scripts in one page
(() => {
  const data = {}, changed = [], bg = [], ct = [];
  let phase = 'bg';
  const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const storage = { local: {
    async get(k) { if (k == null) return clone(data); const o = {}; for (const x of [].concat(k)) if (x in data) o[x] = clone(data[x]); return o; },
    async set(o) { const ch = {}; for (const [k, v] of Object.entries(o)) { ch[k] = { oldValue: data[k], newValue: clone(v) }; data[k] = clone(v); } for (const f of changed) f(clone(ch), 'local'); },
    async remove(k) { for (const x of [].concat(k)) delete data[x]; },
  }, onChanged: { addListener: f => changed.push(f) } };
  const call = async (list, msg, sender) => {
    for (const f of list) {
      let rep; const p = new Promise(r => (rep = r));
      const r = f(clone(msg), sender, v => rep(v));
      if (r === true) return clone(await p);
      if (r !== undefined) return clone(await r);
    }
  };
  window.browser = {
    storage,
    runtime: {
      onMessage: { addListener: f => (phase === 'bg' ? bg : ct).push(f) },
      onInstalled: { addListener() {} },
      sendMessage: m => call(bg, m, { tab: { id: 1 }, frameId: 0 }),
      getURL: p => '/ext/' + p,
      openOptionsPage() {},
    },
    tabs: { sendMessage: (id, m) => call(ct, m, {}), query: async () => [{ id: 1 }], create() {} },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  window.__phase = p => (phase = p);
  window.__store = data;
})();
