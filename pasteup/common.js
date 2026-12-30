// Shared helpers: seeded noise, canvases, blur.
const PU = {};

PU.rng = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

PU.canvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};

// Smooth value noise in 0..1
PU.noise = seed => {
  const r = PU.rng(seed), T = new Float32Array(65536);
  for (let i = 0; i < T.length; i++) T[i] = r();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const x0 = xi & 255, x1 = (xi + 1) & 255, y0 = (yi & 255) << 8, y1 = ((yi + 1) & 255) << 8;
    const a = T[y0 | x0] + (T[y0 | x1] - T[y0 | x0]) * sx;
    const b = T[y1 | x0] + (T[y1 | x1] - T[y1 | x0]) * sx;
    return a + (b - a) * sy;
  };
};

// Three-pass box blur of a Float32 plane, close to a gaussian
PU.blur = (src, w, h, radius) => {
  let a = Float32Array.from(src);
  const r = Math.round(radius);
  if (r < 1) return a;
  let b = new Float32Array(a.length);
  const pass = (from, to, len, lines, step, lineStep) => {
    const norm = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      const o = l * lineStep;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[o + Math.min(len - 1, Math.max(0, i)) * step];
      for (let i = 0; i < len; i++) {
        to[o + i * step] = sum * norm;
        sum += from[o + Math.min(len - 1, i + r + 1) * step] - from[o + Math.max(0, i - r) * step];
      }
    }
  };
  for (let n = 0; n < 3; n++) {
    pass(a, b, w, h, 1, w);
    pass(b, a, h, w, w, 1);
  }
  return a;
};

PU.clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
PU.smooth = (e0, e1, v) => {
  const t = PU.clamp((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

// Draw an image so it covers the whole canvas
PU.cover = (ctx, img, w, h) => {
  const s = Math.max(w / img.width, h / img.height);
  ctx.drawImage(img, (w - img.width * s) / 2, (h - img.height * s) / 2, img.width * s, img.height * s);
};
