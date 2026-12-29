// Metadata strippers. Each takes a Uint8Array and returns a new one.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFStream } from 'pdf-lib';
import { unzipSync, zipSync } from 'fflate';

const txt = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const join = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const need = (ok) => { if (!ok) throw new Error('This file looks damaged, so it was not changed.'); };

function exifOrientation(s) {
  // s is a whole APP1 segment: FF E1 len "Exif\0\0" TIFF
  if (txt(s, 4, 4) !== 'Exif') return 1;
  const t = s.subarray(10), le = t[0] === 0x49;
  const r16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const ifd = le ? u32le(t, 4) : u32(t, 4);
  for (let i = 0; i < r16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    if (r16(e) === 0x0112) return r16(e + 8) || 1;
  }
  return 1;
}

export function jpeg(b) {
  need(b[0] === 0xff && b[1] === 0xd8);
  const parts = [];
  let o = 2, orient = 1, ended = false;
  while (o < b.length) {
    need(b[o] === 0xff);
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xd9) { ended = true; break; } // anything after the end marker is dropped
    const len = (b[o + 2] << 8) | b[o + 3];
    need(len >= 2 && o + 2 + len <= b.length);
    const seg = b.subarray(o, o + 2 + len);
    o += 2 + len;
    if (m === 0xe1) { const v = exifOrientation(seg); if (v > 1 && v < 9) orient = v; continue; }
    if (m === 0xe0) continue;
    if (m === 0xe2 && txt(seg, 4, 11) !== 'ICC_PROFILE') continue;
    if ((m >= 0xe3 && m <= 0xed) || m === 0xef || m === 0xfe) continue;
    parts.push(seg);
    if (m === 0xda) { // copy the compressed data up to the next real marker
      let p = o;
      while (p < b.length - 1 && !(b[p] === 0xff && b[p + 1] !== 0 && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++;
      if (p >= b.length - 1) p = b.length;
      parts.push(b.subarray(o, p));
      o = p;
    }
  }
  const head = [new Uint8Array([0xff, 0xd8])];
  // Orientation is the one tag kept: without it sideways photos display wrong.
  if (orient !== 1) head.push(new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0,
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orient, 0, 0, 0, 0, 0, 0]));
  need(ended || parts.length);
  return join([...head, ...parts, new Uint8Array([0xff, 0xd9])]);
}

export function png(b) {
  const keep = new Set('IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP sBIT cICP acTL fcTL fdAT bKGD pHYs'.split(' '));
  const parts = [b.subarray(0, 8)];
  for (let o = 8; o + 12 <= b.length;) {
    const len = u32(b, o), type = txt(b, o + 4, 4);
    need(o + 12 + len <= b.length);
    if (keep.has(type)) parts.push(b.subarray(o, o + 12 + len));
    o += 12 + len;
    if (type === 'IEND') break;
  }
  return join(parts);
}

function riff(b, keep, patch) {
  const parts = [];
  const end = Math.min(b.length, 8 + u32le(b, 4));
  for (let o = 12; o + 8 <= end;) {
    const id = txt(b, o, 4), len = u32le(b, o + 4), size = 8 + len + (len & 1);
    if (keep.has(id)) {
      const c = new Uint8Array(size);
      c.set(b.subarray(o, o + size));
      if (patch) patch(id, c);
      parts.push(c);
    }
    o += size;
  }
  const body = join(parts), head = b.slice(0, 12);
  new DataView(head.buffer).setUint32(4, body.length + 4, true);
  return join([head, body]);
}
export const webp = (b) => riff(b, new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']),
  (id, c) => { if (id === 'VP8X') c[8] &= ~0x0c; });
export const wav = (b) => riff(b, new Set(['fmt ', 'data', 'fact', 'ds64']));

export function gif(b) {
  need(txt(b, 0, 3) === 'GIF');
  const table = (f) => (f & 0x80 ? 3 * (2 << (f & 7)) : 0);
  let o = 13 + table(b[10]);
  const parts = [b.subarray(0, o)];
  const blocks = (p) => { while (p < b.length && b[p]) p += b[p] + 1; return p + 1; };
  while (o < b.length && b[o] !== 0x3b) {
    const s = o;
    if (b[o] === 0x21) {
      const label = b[o + 1];
      o = blocks(o + 2);
      const app = label === 0xff ? txt(b, s + 3, 11) : '';
      if (label === 0xf9 || label === 0x01 || app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0') parts.push(b.subarray(s, o));
    } else {
      need(b[o] === 0x2c);
      o = blocks(o + 10 + table(b[o + 9]) + 1);
      parts.push(b.subarray(s, o));
    }
  }
  parts.push(new Uint8Array([0x3b]));
  return join(parts);
}

export function mp3(b) {
  let s = 0, e = b.length;
  while (txt(b, s, 3) === 'ID3') {
    s += 10 + ((b[s + 6] << 21) | (b[s + 7] << 14) | (b[s + 8] << 7) | b[s + 9]) + (b[s + 5] & 0x10 ? 10 : 0);
  }
  for (;;) {
    if (e - s >= 128 && txt(b, e - 128, 3) === 'TAG') e -= 128;
    else if (e - s >= 227 && txt(b, e - 227, 4) === 'TAG+') e -= 227;
    else if (e - s >= 32 && txt(b, e - 32, 8) === 'APETAGEX') e -= u32le(b, e - 20) + (b[e - 9] & 0x80 ? 32 : 0);
    else if (e - s >= 15 && txt(b, e - 9, 9) === 'LYRICS200') e -= 15 + Number(txt(b, e - 15, 6));
    else break;
  }
  need(e > s);
  return b.slice(s, e);
}

export function flac(b) {
  let o = 0;
  if (txt(b, 0, 3) === 'ID3') o = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
  need(txt(b, o, 4) === 'fLaC');
  o += 4;
  const kept = [];
  for (let last = false; !last;) {
    need(o + 4 <= b.length);
    last = !!(b[o] & 0x80);
    const type = b[o] & 0x7f, len = (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    if (type === 0 || type === 3 || type === 5) kept.push(b.slice(o, o + 4 + len));
    o += 4 + len;
  }
  kept.forEach((k, i) => { k[0] = (k[0] & 0x7f) | (i === kept.length - 1 ? 0x80 : 0); });
  let e = b.length;
  if (txt(b, e - 128, 3) === 'TAG') e -= 128;
  return join([new Uint8Array([0x66, 0x4c, 0x61, 0x43]), ...kept, b.subarray(o, e)]);
}

// MP4 / MOV / M4A. Boxes are blanked in place, so no byte offset moves.
export function mp4(input) {
  const b = input.slice();
  const dv = new DataView(b.buffer);
  const boxes = (s, e) => {
    const out = [];
    for (let o = s; o + 8 <= e;) {
      let size = u32(b, o), head = 8;
      if (size === 1) { size = Number(dv.getBigUint64(o + 8)); head = 16; }
      else if (size === 0) size = e - o;
      need(size >= head);
      const end = Math.min(o + size, e);
      out.push({ type: txt(b, o + 4, 4), start: o, body: o + head, end });
      o += size;
    }
    return out;
  };
  const blank = (x) => { b.set([0x66, 0x72, 0x65, 0x65], x.start + 4); b.fill(0, x.body, x.end); };
  const find = (x, ...path) => path.reduce((p, t) => p && boxes(p.body, p.end).find((c) => c.type === t), x);
  const times = (x) => b.fill(0, x.body + 4, x.body + 4 + (b[x.body] === 1 ? 16 : 8));

  // Timed metadata tracks (per-frame location and the like): zero their samples.
  const wipeSamples = (trak) => {
    const stbl = find(trak, 'mdia', 'minf', 'stbl');
    if (!stbl) return;
    const get = (t) => find(stbl, t);
    const stsz = get('stsz'), stsc = get('stsc'), stco = get('stco') || get('co64');
    if (!stsz || !stsc || !stco) return;
    const fixed = u32(b, stsz.body + 4), count = u32(b, stsz.body + 8);
    const runs = [];
    for (let i = 0; i < u32(b, stsc.body + 4); i++) runs.push([u32(b, stsc.body + 8 + i * 12), u32(b, stsc.body + 12 + i * 12)]);
    let sample = 0, run = 0;
    for (let c = 0; c < u32(b, stco.body + 4); c++) {
      while (run + 1 < runs.length && runs[run + 1][0] <= c + 1) run++;
      let at = stco.type === 'co64' ? Number(dv.getBigUint64(stco.body + 8 + c * 8)) : u32(b, stco.body + 8 + c * 4);
      for (let k = 0; k < (runs[run]?.[1] || 0) && sample < count; k++, sample++) {
        const n = fixed || u32(b, stsz.body + 12 + sample * 4);
        b.fill(0, at, Math.min(at + n, b.length));
        at += n;
      }
    }
  };

  const walk = (s, e) => {
    for (const x of boxes(s, e)) {
      if (['udta', 'meta', 'uuid', 'free', 'skip', 'XMP_', 'tref'].includes(x.type)) blank(x);
      else if (['mvhd', 'tkhd', 'mdhd'].includes(x.type)) times(x);
      else if (x.type === 'hdlr') b.fill(0, x.body + 24, x.end);
      else if (x.type === 'trak') {
        const h = find(x, 'mdia', 'hdlr');
        const kind = h ? txt(b, h.body + 8, 4) : '';
        if (kind === 'meta' || kind === 'camm') { wipeSamples(x); blank(x); }
        else {
          const stsd = find(x, 'mdia', 'minf', 'stbl', 'stsd');
          // video sample entry: clear vendor and encoder name
          if (kind === 'vide' && stsd) {
            const entry = stsd.body + 8;
            b.fill(0, entry + 20, entry + 24);
            b.fill(0, entry + 50, entry + 82);
          }
          walk(x.body, x.end);
        }
      } else if (['moov', 'mdia', 'minf', 'stbl', 'edts', 'moof', 'traf', 'mvex'].includes(x.type)) walk(x.body, x.end);
    }
  };
  need(boxes(0, b.length).some((x) => x.type === 'moov'));
  walk(0, b.length);
  return b;
}

export async function pdf(b) {
  let doc;
  try { doc = await PDFDocument.load(b, { updateMetadata: false }); }
  catch (e) {
    throw new Error(/encrypt/i.test(e.message) ? 'This PDF is password protected or encrypted. Remove the protection first.' : 'This PDF could not be read.');
  }
  const ctx = doc.context;
  delete ctx.trailerInfo.Info;
  delete ctx.trailerInfo.ID;
  const n = (s) => PDFName.of(s);
  const drop = ['Metadata', 'PieceInfo', 'LastModified'].map(n);
  const names = doc.catalog.lookup(n('Names'));
  if (names instanceof PDFDict) names.delete(n('EmbeddedFiles'));
  doc.catalog.delete(n('AF'));
  const scrub = (obj) => {
    if (obj instanceof PDFArray) { obj.asArray().forEach(scrub); return; }
    const d = obj instanceof PDFStream ? obj.dict : obj;
    if (!(d instanceof PDFDict)) return;
    drop.forEach((k) => d.delete(k));
    const sub = d.get(n('Subtype'));
    // comments and highlights carry the author's name and timestamps
    if (d.get(n('Rect')) && sub !== n('Widget')) ['T', 'M', 'CreationDate', 'NM', 'Subj'].forEach((k) => d.delete(n(k)));
    if (sub === n('FileAttachment')) d.delete(n('FS'));
    for (const [, v] of d.entries()) if (!(v instanceof PDFRef)) scrub(v);
  };
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    scrub(obj);
    if (obj instanceof PDFRawStream && obj.dict.get(n('Filter')) === n('DCTDecode')) {
      try {
        const clean = jpeg(obj.contents);
        const dict = obj.dict;
        dict.set(n('Length'), ctx.obj(clean.length));
        ctx.assign(ref, PDFRawStream.of(dict, clean));
      } catch { /* leave an unusual image stream alone */ }
    }
  }
  // Delete everything no longer referenced, so removed data is not left in the file.
  const live = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Encrypt].filter(Boolean);
  while (stack.length) {
    let x = stack.pop();
    if (x instanceof PDFRef) {
      if (live.has(x.tag)) continue;
      live.add(x.tag);
      x = ctx.lookup(x);
    }
    if (x instanceof PDFStream) x = x.dict;
    if (x instanceof PDFDict) for (const [, v] of x.entries()) stack.push(v);
    else if (x instanceof PDFArray) stack.push(...x.asArray());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!live.has(ref.tag)) ctx.delete(ref);
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}

const enc = new TextEncoder(), dec = new TextDecoder();
const images = { jpg: jpeg, jpeg, png, gif, webp };

// Word, Excel, PowerPoint and OpenDocument files are zip archives.
export function office(b) {
  const files = unzipSync(b);
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const out = {};
  const order = Object.keys(files).sort((a, c) => (c === 'mimetype') - (a === 'mimetype'));
  for (const name of order) {
    let data = files[name];
    const ext = name.split('.').pop().toLowerCase();
    if (name === 'docProps/core.xml') data = enc.encode(xml + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>');
    else if (name === 'docProps/app.xml') data = enc.encode(xml + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"/>');
    else if (name === 'docProps/custom.xml') data = enc.encode(xml + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>');
    else if (name === 'meta.xml') data = enc.encode('<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>');
    else if (images[ext]) { try { data = images[ext](data); } catch { /* not really that type */ } }
    else if (ext === 'xml') {
      const s = dec.decode(data);
      let t = s
        .replace(/\s(w|w14|w15):(author|initials|date|userId|providerId)="[^"]*"/g, (m, p, a) => (a === 'author' ? ` ${p}:author=""` : ''))
        .replace(/\sw:rsid\w*="[^"]*"/g, '')
        .replace(/<w:rsids>[\s\S]*?<\/w:rsids>/g, '');
      if (/comments|Authors|authors|persons/.test(name)) {
        t = t.replace(/<author>[^<]*<\/author>/g, '<author></author>')
          .replace(/\s(name|initials|displayName|userId|providerId|dT|dt)="[^"]*"/g, (m, a) => (a === 'name' || a === 'initials' || a === 'displayName' ? ` ${a}=""` : ''))
          .replace(/<dc:(creator|date)>[^<]*<\/dc:\1>/g, '');
      }
      if (t !== s) data = enc.encode(t);
    }
    out[name] = [data, { level: name === 'mimetype' ? 0 : 6, mtime: new Date(1980, 0, 1, 12) }];
  }
  return zipSync(out);
}

// Pick a cleaner by what the file actually is, not only its extension.
export function cleanerFor(b, name) {
  const ext = name.split('.').pop().toLowerCase();
  const at = (o, s) => txt(b, o, s.length) === s;
  if (b[0] === 0xff && b[1] === 0xd8) return jpeg;
  if (b[0] === 0x89 && at(1, 'PNG')) return png;
  if (at(0, 'GIF8')) return gif;
  if (at(0, 'RIFF') && at(8, 'WEBP')) return webp;
  if (at(0, 'RIFF') && at(8, 'WAVE')) return wav;
  if (at(0, '%PDF')) return pdf;
  if (at(0, 'fLaC') || (ext === 'flac' && at(0, 'ID3'))) return flac;
  if (at(0, 'ID3') || (ext === 'mp3' && b[0] === 0xff)) return mp3;
  if (at(4, 'ftyp')) return /^(heic|heix|mif1|msf1|avif|hevc)/.test(txt(b, 8, 4)) ? 'exiftool' : mp4;
  if (ext === 'mov' && (at(4, 'moov') || at(4, 'mdat') || at(4, 'wide'))) return mp4;
  if (b[0] === 0x50 && b[1] === 0x4b && /^(docx|xlsx|pptx|docm|xlsm|pptm|odt|ods|odp)$/.test(ext)) return office;
  return null;
}
