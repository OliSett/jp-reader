/* OPDS catalogs (Komga, Kavita, Calibre-Web, …): browse a library you host and download books/manga from it. */
var JA = globalThis.JA || (globalThis.JA = {});

JA.opds = (() => {
  const BOOK_TYPES = /epub\+zip|comicbook\+zip|x-cbz|cbz|application\/zip/i;
  const headers = lib => (lib.user ? { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(`${lib.user}:${lib.pass || ''}`))) } : {});

  async function get(lib, url) {
    let res;
    try { res = await fetch(url, { headers: headers(lib), credentials: lib.user ? 'omit' : 'include' }); }
    catch { throw new Error("Couldn't reach the library. Is the server on, the address right, and does it allow this app (CORS)?"); }
    if (res.status === 401) throw new Error('The library wants a user name and password (or they were wrong).');
    if (!res.ok) throw new Error(`The library answered ${res.status}.`);
    return res;
  }

  /** One page of a catalog: { title, entries: [{ title, author, summary, nav?: url, files?: [{url,type,name}], cover? }], next? } */
  async function feed(lib, url) {
    url = url || lib.url;
    const xml = new DOMParser().parseFromString(await (await get(lib, url)).text(), 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error("That address doesn't give an OPDS catalog (Atom XML).");
    const abs = href => new URL(href, url).href;
    const links = el => [...el.children].filter(c => c.localName === 'link');
    const text = (el, n) => { const c = [...el.children].find(x => x.localName === n); return c ? c.textContent.trim() : ''; };
    const root = xml.documentElement;
    const nextL = links(root).find(l => l.getAttribute('rel') === 'next');
    const entries = [...root.children].filter(c => c.localName === 'entry').map(e => {
      const ls = links(e);
      const nav = ls.find(l => /opds-catalog|atom\+xml/.test(l.getAttribute('type') || '') && !/acquisition|image|thumbnail/.test(l.getAttribute('rel') || ''));
      const files = ls.filter(l => /acquisition/.test(l.getAttribute('rel') || '') && BOOK_TYPES.test(l.getAttribute('type') || ''))
        .map(l => ({ url: abs(l.getAttribute('href')), type: l.getAttribute('type'), name: l.getAttribute('title') || '' }));
      const img = ls.find(l => /thumbnail/.test(l.getAttribute('rel') || '')) || ls.find(l => /opds-spec.org\/image/.test(l.getAttribute('rel') || ''));
      const author = [...e.children].filter(c => c.localName === 'author').map(a => text(a, 'name')).filter(Boolean).join(', ');
      return { title: text(e, 'title') || 'Untitled', author, summary: (text(e, 'summary') || text(e, 'content')).slice(0, 200), nav: nav && !files.length ? abs(nav.getAttribute('href')) : null, files, cover: img ? abs(img.getAttribute('href')) : null };
    });
    return { title: text(root, 'title') || lib.name, entries, next: nextL ? abs(nextL.getAttribute('href')) : null };
  }

  /** Download a book; returns { buf, name }. */
  async function download(lib, file, title) {
    const res = await get(lib, file.url);
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
    const ext = /epub/.test(file.type) ? '.epub' : '.cbz';
    let name = m ? decodeURIComponent(m[1]) : (title || 'book') + ext;
    if (!/\.(epub|cbz|zip)$/i.test(name)) name += ext;
    return { buf: await res.arrayBuffer(), name };
  }

  return { feed, download };
})();
