/* Manga / comics: CBZ or ZIP files of page images. Folders inside the archive become chapters. */
var JA = globalThis.JA || (globalThis.JA = {});

JA.manga = (() => {
  const IMG = /\.(jpe?g|png|webp|gif|avif)$/i;
  // natural sort: page2 before page10
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const mime = n => (/\.png$/i.test(n) ? 'image/png' : /\.webp$/i.test(n) ? 'image/webp' : /\.gif$/i.test(n) ? 'image/gif' : /\.avif$/i.test(n) ? 'image/avif' : 'image/jpeg');

  /** Is this file a comic archive (and not an EPUB)? */
  async function isComic(buf, name) {
    if (/\.cbz$/i.test(name)) return true;
    if (/\.epub$/i.test(name)) return false;
    try {
      let epub = false, imgs = 0;
      await JA.archive.unzip(buf, n => { if (n === 'META-INF/container.xml') epub = true; else if (IMG.test(n)) imgs++; return false; });
      return !epub && imgs > 0;
    } catch { return false; }
  }

  async function open(buf) {
    const files = await JA.archive.unzip(buf, n => IMG.test(n) && !/(^|\/)(__MACOSX|\.)/.test(n));
    if (!files.length) throw new Error('No page images in this archive.');
    files.sort((a, b) => coll.compare(a.name, b.name));
    const byDir = new Map();
    for (const f of files) {
      const dir = f.name.includes('/') ? f.name.slice(0, f.name.lastIndexOf('/')) : '';
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(f.name);
    }
    const chapters = [...byDir.entries()].map(([dir, pages], i) => ({ title: dir ? dir.split('/').pop() : `Pages`, pages, i }));
    const data = new Map(files.map(f => [f.name, f.data]));
    return { chapters, data, mime };
  }

  /** A page image, shrunk so the long side is at most `max` px, as base64 JPEG (for OCR). */
  async function pageForOcr(blob, max = 1568) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image could not be read')); i.src = url; });
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return { data: c.toDataURL('image/jpeg', 0.85).split(',')[1], w: img.naturalWidth, h: img.naturalHeight };
    } finally { URL.revokeObjectURL(url); }
  }

  return { open, isComic, pageForOcr, mime, IMG };
})();
