const $ = id => document.getElementById(id);
const view = $('view');
let mode = 'rip', drag = null, snapshot = null, timer = 0;

const ripOpts = () => ({
  ragged: $('ragged').value / 100,
  flap: $('flap').value / 100,
  relief: $('relief').value / 100,
  clearHoles: $('clearHoles').checked,
});
const bleedOpts = () => ({
  text: $('text').value,
  font: $('font').value,
  spread: $('spread').value / 100,
  soak: $('soak').value / 100,
  feather: $('feather').value / 100,
  amount: $('amount').value / 100,
  ink: $('ink').value,
  paper: $('paper').value,
  keepColor: $('keepColor').checked,
  real: $('real').checked,
});

function draw() {
  if (mode === 'rip') Rip.render(view, ripOpts());
  else Bleed.render(view, bleedOpts());
}
function later() {
  clearTimeout(timer);
  timer = setTimeout(draw, 60);
}

function setMode(m) {
  mode = m;
  $('tabRip').classList.toggle('on', m === 'rip');
  $('tabBleed').classList.toggle('on', m === 'bleed');
  $('ripPanel').hidden = m !== 'rip';
  $('bleedPanel').hidden = m !== 'bleed';
  draw();
}
$('tabRip').onclick = () => setMode('rip');
$('tabBleed').onclick = () => setMode('bleed');

function load(input, done) {
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      done(await createImageBitmap(file));
      draw();
    } catch {
      alert('That file is not an image this browser can read.');
    }
  };
}
load($('topFile'), img => Rip.setTop(img));
load($('underFile'), img => Rip.setUnder(img));
load($('artFile'), img => Bleed.setArt(img));

['ragged', 'flap', 'clearHoles'].forEach(id => ($(id).oninput = later));
$('relief').oninput = () => { Rip.invalidate(); later(); };
['text', 'font', 'spread', 'soak', 'feather', 'amount', 'ink', 'paper', 'keepColor', 'real'].forEach(id => ($(id).oninput = later));
$('text').addEventListener('input', () => { Bleed.setArt(null); $('artFile').value = ''; });

// Hex boxes and colour swatches stay in step
['ink', 'paper'].forEach(id => {
  const swatch = $(id), hex = $(id + 'Hex');
  swatch.addEventListener('input', () => (hex.value = swatch.value.toUpperCase()));
  hex.oninput = () => {
    let v = hex.value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(v)) v = v.replace(/./g, '$&$&');
    if (!/^[0-9a-f]{6}$/i.test(v)) return;
    swatch.value = '#' + v.toLowerCase();
    later();
  };
  // tidy up (or undo a half-typed code) on leaving the box
  hex.onchange = () => (hex.value = swatch.value.toUpperCase());
});

$('undo').onclick = () => { Rip.undo(); draw(); };
$('clear').onclick = () => { Rip.clear(); draw(); };
$('shuffle').onclick = () => { Rip.shuffle(); draw(); };

const point = e => {
  const b = view.getBoundingClientRect();
  return { x: (e.clientX - b.left) * view.width / b.width, y: (e.clientY - b.top) * view.height / b.height };
};
// A circle the size of the rip: follows the mouse, and appears while the width slider moves
let brushTimer = 0;
function showBrush(x, y) {
  const b = view.getBoundingClientRect();
  const size = $('width').value / 100 * Math.min(b.width, b.height);
  const brush = $('brush');
  brush.style.width = brush.style.height = size + 'px';
  brush.style.left = (x ?? b.left + b.width / 2) + 'px';
  brush.style.top = (y ?? b.top + b.height / 2) + 'px';
  brush.hidden = false;
  clearTimeout(brushTimer);
}
const hideBrush = () => ($('brush').hidden = true);
$('width').oninput = () => {
  showBrush();
  brushTimer = setTimeout(hideBrush, 900);
};
view.addEventListener('pointermove', e => {
  if (mode === 'rip' && e.pointerType === 'mouse' && !drag) showBrush(e.clientX, e.clientY);
});
view.addEventListener('pointerleave', hideBrush);
view.addEventListener('pointerdown', hideBrush);
addEventListener('scroll', hideBrush, true);

view.onpointerdown = e => {
  if (mode !== 'rip') return;
  view.setPointerCapture(e.pointerId);
  drag = [point(e)];
  snapshot = PU.canvas(view.width, view.height);
  snapshot.getContext('2d').drawImage(view, 0, 0);
};
view.onpointermove = e => {
  if (!drag) return;
  drag.push(point(e));
  const x = view.getContext('2d');
  x.drawImage(snapshot, 0, 0);
  x.strokeStyle = 'rgba(255,60,60,0.7)';
  x.lineWidth = $('width').value / 100 * Math.min(view.width, view.height);
  x.lineCap = x.lineJoin = 'round';
  x.globalAlpha = 0.45;
  x.beginPath();
  drag.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
  x.stroke();
  x.globalAlpha = 1;
};
view.onpointerup = () => {
  if (!drag) return;
  const length = drag.reduce((s, p, i) => (i ? s + Math.hypot(p.x - drag[i - 1].x, p.y - drag[i - 1].y) : 0), 0);
  if (length > 30) Rip.add(drag, $('width').value / 100);
  drag = null;
  draw();
};
view.onpointercancel = () => { drag = null; draw(); };

$('save').onclick = () => {
  view.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pasteup-${mode}-${Date.now()}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
};

Rip.init();
// #demo and #bleed are for quick visual checks
if (location.hash === '#demo') {
  const [w, h] = Rip.size();
  const line = (x0, y0, x1, y1) => Array.from({ length: 12 }, (_, i) => ({
    x: (x0 + (x1 - x0) * i / 11) * w,
    y: (y0 + (y1 - y0) * i / 11 + Math.sin(i / 3) * 0.015) * h,
  }));
  Rip.add(line(0.0, 0.06, 0.4, 0.27), 0.16);
  Rip.add(line(0.99, 0.5, 0.45, 0.6), 0.13);
  Rip.add(line(0.2, 0.93, 0.52, 0.76), 0.11);
}
if (location.hash === '#bleed') setMode('bleed');
else draw();
