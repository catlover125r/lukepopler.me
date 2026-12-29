import './shim.js';
import { parseMetadata, writeMetadata } from '@uswriting/exiftool';
import { cleanerFor } from './clean.js';

const fetchWasm = () => fetch(new URL('./zeroperl.wasm', self.location.href));

async function read(name, data) {
  const r = await parseMetadata({ name, data }, { args: ['-json', '-G1', '-a', '-u', '-ee'], fetch: fetchWasm });
  if (!r.success) throw new Error(r.error || 'Could not read this file.');
  const tags = JSON.parse(r.data)[0] || {};
  // these describe the temporary copy in the browser, not your file
  return Object.entries(tags)
    .filter(([k]) => k !== 'SourceFile' && !/^(ExifTool|System):/.test(k))
    .map(([k, v]) => {
      const i = k.indexOf(':');
      return [k.slice(0, i), k.slice(i + 1), typeof v === 'object' ? JSON.stringify(v) : String(v)];
    });
}

self.onmessage = async ({ data: { file, mode } }) => {
  try {
    if (mode === 'read') { self.postMessage({ tags: await read(file.name, file) }); return; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const cleaner = cleanerFor(bytes, file.name);
    if (!cleaner) throw new Error('This file type cannot be cleaned completely here, so it was not changed.');
    let out;
    if (cleaner === 'exiftool') {
      const r = await writeMetadata({ name: file.name, data: bytes }, { all: '' }, { args: ['--ICC_Profile:all'], fetch: fetchWasm });
      if (!r.success) throw new Error(r.error || 'Could not clean this file.');
      out = new Uint8Array(r.data);
    } else out = await cleaner(bytes);
    const same = out.length === bytes.length && out.every((v, i) => v === bytes[i]);
    let tags = null;
    try { tags = await read(file.name, new Blob([out])); } catch { /* the check is optional */ }
    self.postMessage({ out, tags, same }, [out.buffer]);
  } catch (e) {
    self.postMessage({ error: e.message || String(e) });
  }
};
