// Ink soaking into paper.
const Bleed = (() => {
  let art = null;

  function source(o) {
    if (art) {
      const s = 1600 / Math.max(art.width, art.height);
      const c = PU.canvas(Math.round(art.width * s), Math.round(art.height * s));
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(art, 0, 0, c.width, c.height);
      return c;
    }
    const c = PU.canvas(1200, 1500), x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 1500);
    const lines = (o.text || ' ').split('\n');
    const [style, weight, ...family] = o.font.startsWith('italic') ? o.font.split(' ') : ['normal', ...o.font.split(' ')];
    const font = size => `${style} ${weight} ${size}px ${family.join(' ')}`;
    x.font = font(100);
    const widest = Math.max(1, ...lines.map(l => x.measureText(l).width));
    const size = Math.min(100 * 980 / widest, 1200 / lines.length / 1.05);
    x.font = font(size);
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#000';
    lines.forEach((l, i) => x.fillText(l, 600, 750 + (i - (lines.length - 1) / 2) * size));
    return c;
  }

  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

  const luma = c => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;

  function render(target, o) {
    const src = source(o), W = src.width, H = src.height;
    const d = src.getContext('2d').getImageData(0, 0, W, H).data;
    const n = PU.noise(3), fine = PU.noise(17), N = W * H;
    const colored = art && o.keepColor;

    // ink coverage, plus colour premultiplied by it so colours can bleed too
    const cov = new Float32Array(N), pr = new Float32Array(N), pg = new Float32Array(N), pb = new Float32Array(N);
    const warp = o.feather * 11;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const sx = PU.clamp(Math.round(x + (n(x / 7, y / 7) - 0.5) * warp + (fine(x / 2.4, y / 2.4) - 0.5) * warp * 0.8), 0, W - 1);
        const sy = PU.clamp(Math.round(y + (n(x / 7 + 91, y / 7) - 0.5) * warp + (fine(x / 2.4 + 57, y / 2.4) - 0.5) * warp * 0.8), 0, H - 1);
        const j = (sy * W + sx) * 4, i = y * W + x;
        const dark = 1 - Math.min(d[j], d[j + 1], d[j + 2]) / 255;
        const a = colored ? PU.smooth(0.08, 0.6, dark) : 1 - (d[j] * 0.3 + d[j + 1] * 0.59 + d[j + 2] * 0.11) / 255;
        cov[i] = a;
        pr[i] = d[j] * a; pg[i] = d[j + 1] * a; pb[i] = d[j + 2] * a;
      }

    const core = PU.blur(cov, W, H, 1 + o.spread * 7);
    const halo = PU.blur(cov, W, H, 3 + o.soak * 24);
    const tr = PU.blur(pr, W, H, 2 + o.spread * 6), tg = PU.blur(pg, W, H, 2 + o.spread * 6), tb = PU.blur(pb, W, H, 2 + o.spread * 6);
    const tw = PU.blur(cov, W, H, 2 + o.spread * 6);
    const ink = rgb(o.ink), paper = rgb(o.paper);

    target.width = W; target.height = H;
    const out = target.getContext('2d'), id = out.createImageData(W, H);
    const edge = 0.5 - o.spread * 0.36;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const fibre = fine(x / 1.7, y / 5) * 0.5 + fine(x / 5 + 31, y / 1.7) * 0.5 - 0.5;
        const blot = n(x / 55, y / 55);
        const body = PU.smooth(edge - 0.09, edge + 0.12, core[i] + fibre * 0.3 * o.feather);
        const soaked = PU.clamp(halo[i] * 1.5 + fibre * 0.22) * o.soak * 0.75;
        let a = Math.max(body * (0.86 + blot * 0.2 + fibre * 0.16), soaked);
        a = PU.clamp(a * o.amount);
        const grain = 1 + (fine(x / 2, y / 2) - 0.5) * 0.09 + (n(x / 14, y / 14) - 0.5) * 0.035;
        const col = colored && tw[i] > 0.002 ? [tr[i] / tw[i], tg[i] / tw[i], tb[i] / tw[i]] : ink;
        // real ink only darkens paper; otherwise light ink sits on top so it still shows
        const lift = o.real ? 0 : PU.smooth(-20, 60, luma(col) - luma(paper));
        for (let k = 0; k < 3; k++) {
          const p = paper[k] * grain;
          const sunk = col[k] * p / 255;
          id.data[i * 4 + k] = p * (1 - a) + (sunk + (col[k] * grain - sunk) * lift) * a;
        }
        id.data[i * 4 + 3] = 255;
      }
    out.putImageData(id, 0, 0);
  }

  return { render, setArt(img) { art = img; } };
})();
