const mode = document.body.dataset.mode;
const $ = (id) => document.getElementById(id);
const input = $('file'), drop = $('drop'), status = $('status'), out = $('out');
let worker, url;

const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

function tables(tags) {
  const groups = new Map();
  for (const [g, name, value] of tags) {
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([name, value]);
  }
  const box = el('div');
  for (const [g, rows] of groups) {
    box.append(el('h2', g), el('hr'));
    const t = el('table');
    for (const [name, value] of rows) {
      const tr = el('tr');
      tr.append(el('td', name.replace(/([a-z])([A-Z])/g, '$1 $2')), el('td', value));
      t.append(tr);
    }
    box.append(t);
  }
  return box;
}

function run(file) {
  if (!file) return;
  if (worker) worker.terminate();
  if (url) URL.revokeObjectURL(url);
  out.replaceChildren();
  if (file.size > 1024 ** 3) { status.textContent = 'That file is over 1 GB, too large to handle in a browser.'; return; }
  status.textContent = mode === 'read' ? 'Reading…' : 'Removing…';
  worker = new Worker('/metatool/worker.js', { type: 'module' });
  worker.onerror = () => { status.textContent = 'Something went wrong. Reload the page and try again.'; };
  worker.onmessage = ({ data }) => {
    worker.terminate();
    if (data.error) { status.textContent = data.error; return; }
    status.textContent = '';
    if (mode === 'read') show(file, data.tags);
    else cleaned(file, data);
  };
  worker.postMessage({ file, mode });
}

function show(file, tags) {
  out.append(el('p', `${tags.length} fields in ${file.name}`, 'big'));
  const get = (n) => tags.find((t) => t[0] === 'Composite' && t[1] === n)?.[2];
  const gps = get('GPSPosition');
  if (gps) out.append(el('p', `Location stored in this file: ${gps}`));
  const copy = el('button', 'Copy as text');
  copy.onclick = async () => {
    await navigator.clipboard.writeText(tags.map((t) => `${t[0]}:${t[1]}: ${t[2]}`).join('\n'));
    copy.textContent = 'Copied';
  };
  out.append(copy, tables(tags));
}

function cleaned(file, { out: bytes, tags, same }) {
  const dot = file.name.lastIndexOf('.');
  const name = dot > 0 ? `${file.name.slice(0, dot)}-clean${file.name.slice(dot)}` : `${file.name}-clean`;
  const blob = new Blob([bytes], { type: file.type || 'application/octet-stream' });
  url = URL.createObjectURL(blob);
  out.append(el('p', same ? 'No hidden metadata found in this file' : 'Metadata removed', 'big'));
  const a = el('a', `Download ${name}`, 'button');
  a.href = url;
  a.download = name;
  // Saving through the file picker avoids the download manager, which records where a file came from.
  if (window.showSaveFilePicker) {
    a.textContent = `Save ${name}`;
    a.onclick = async (event) => {
      event.preventDefault();
      try {
        const to = await (await showSaveFilePicker({ suggestedName: name })).createWritable();
        await to.write(blob);
        await to.close();
        a.textContent = 'Saved';
      } catch (e) {
        if (e.name !== 'AbortError') status.textContent = 'Could not save the file. Try again.';
      }
    };
  }
  out.append(a, el('p', 'Your original file is unchanged. The file name itself is not edited, so rename it if it says too much.', 'note'));
  if (!tags) { out.append(el('p', 'The new file could not be re-read to check it.')); return; }
  out.append(el('h2', 'Still readable in the new file'), el('hr'),
    el('p', 'Read back from the cleaned copy. These describe the image or media itself, such as its size and format, and are needed to open it.', 'note'));
  out.append(tables(tags));
}

input.onchange = () => { run(input.files[0]); input.value = ''; };
for (const t of ['dragenter', 'dragover']) addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const t of ['dragleave', 'drop']) addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); });
addEventListener('drop', (e) => run(e.dataTransfer.files[0]));
