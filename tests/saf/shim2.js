(() => {
  const T = window.top, isTop = window === T, myId = isTop ? 0 : 1;
  if (isTop) { T.__data = {}; T.__changed = []; T.__bg = []; T.__ct = { 0: [], 1: [] }; T.__ph = 'bg'; }
  const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const call = async (list, msg, sender) => {
    for (const f of list) {
      let rep; const p = new Promise(r => (rep = r));
      const r = f(clone(msg), sender, v => rep(v));
      if (r === true) return clone(await p);
      if (r !== undefined) return clone(await r);
    }
  };
  const data = T.__data;
  window.browser = {
    storage: { local: {
      async get(k) { const o = {}; for (const x of [].concat(k)) if (x in data) o[x] = clone(data[x]); return o; },
      async set(o) { const ch = {}; for (const [k, v] of Object.entries(o)) { ch[k] = { oldValue: data[k], newValue: clone(v) }; data[k] = clone(v); } for (const f of T.__changed) f(clone(ch), 'local'); },
    }, onChanged: { addListener: f => T.__changed.push(f) } },
    runtime: {
      onMessage: { addListener: f => (isTop && T.__ph === 'bg' ? T.__bg : T.__ct[myId]).push(f) },
      onInstalled: { addListener() {} },
      sendMessage: m => call(T.__bg, m, { tab: { id: 1 }, frameId: myId }),
      getURL: p => '/ext/' + p,
    },
    tabs: { sendMessage: async (id, m, opt) => {
      if (opt && opt.frameId !== undefined) return call(T.__ct[opt.frameId] || [], m, {});
      let out; for (const id2 of [0, 1]) { const r = await call(T.__ct[id2], m, {}); if (out === undefined) out = r; } return out;
    }, query: async () => [{ id: 1 }] },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  window.__phase = p => { T.__ph = p; };
  window.__store = data;
})();
