// Torn pasted-up posters.
const Rip = (() => {
  let W = 1200, H = 1600, seed = 7;
  let topImg = null, underImg = null;
  let rips = [];
  let shade = null, topCache = null, underCache = null, pulp = null;

  // Default artwork so the tool works before anything is loaded
  function demo(under) {
    const c = PU.canvas(1200, 1600), x = c.getContext('2d');
    if (under) {
      const g = x.createLinearGradient(0, 0, 1200, 1600);
      ['#1f3c88', '#d7263d', '#f49d37', '#e9e3d0', '#2a9d8f'].forEach((col, i) => g.addColorStop(i / 4, col));
      x.fillStyle = g; x.fillRect(0, 0, 1200, 1600);
      x.fillStyle = '#121212';
      x.font = '900 230px "Helvetica Neue"';
      for (let i = 0; i < 8; i++) x.fillText('TONIGHT', i % 2 ? -160 : 40, 200 + i * 205);
    } else {
      x.fillStyle = '#e8e6e1'; x.fillRect(0, 0, 1200, 1600);
      x.fillStyle = '#171717';
      x.font = '900 370px "Helvetica Neue"';
      x.textAlign = 'center';
      ['RIP', 'IT', 'UP'].forEach((t, i) => x.fillText(t, 600, 480 + i * 380));
      x.fillStyle = '#d7263d'; x.fillRect(90, 1400, 1020, 60);
    }
    return c;
  }

  function resize() {
    const img = topImg || demo(false);
    const s = 1600 / Math.max(img.width, img.height);
    W = Math.round(img.width * s); H = Math.round(img.height * s);
  }

  // Soft drawing that also works in Safari, which lacks ctx.filter: the shape is
  // drawn off-canvas and only its blurred shadow lands on the canvas
  function blurred(x, color, blur, draw) {
    const far = 20000;
    x.save();
    x.shadowColor = color;
    x.shadowBlur = blur * 2;
    x.shadowOffsetX = far;
    x.fillStyle = x.strokeStyle = '#000';
    x.translate(-far, 0);
    draw();
    x.restore();
  }

  // Height field of glued paper: long creases plus soft lumps, lit from upper left
  function buildShade() {
    const c = PU.canvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    const r = PU.rng(seed * 31 + 1), n = PU.noise(seed * 13 + 5);
    x.fillStyle = '#808080'; x.fillRect(0, 0, W, H);
    // glued paper buckles into long tapered ridges, mostly hanging one way, in loose clusters
    const lean = 1.35 + r() * 0.25;
    const ridge = (px, py, a, len, wide, alpha) => {
      const tx = Math.cos(a), ty = Math.sin(a), nx = -ty, ny = tx;
      const bend = (r() - 0.5) * len * 0.22;
      // a highlight and a shadow side by side reads as a raised fold
      [['255,255,255', 0], ['0,0,0', wide * 1.15]].forEach(([col, off]) => {
        const ox = px + nx * off, oy = py + ny * off;
        blurred(x, `rgba(${col},${alpha})`, 1 + wide * 0.55, () => {
          x.beginPath();
          x.moveTo(ox, oy);
          x.quadraticCurveTo(ox + tx * len / 2 + nx * (bend + wide), oy + ty * len / 2 + ny * (bend + wide), ox + tx * len, oy + ty * len);
          x.quadraticCurveTo(ox + tx * len / 2 + nx * (bend - wide), oy + ty * len / 2 + ny * (bend - wide), ox, oy);
          x.fill();
        });
      });
    };
    for (let c = 0; c < 16; c++) {
      const cx = r() * W, cy = r() * H * 0.9, ca = lean + (r() - 0.5) * 0.7;
      const count = 2 + Math.floor(r() * 5);
      for (let i = 0; i < count; i++)
        ridge(cx + (r() - 0.5) * 190, cy + (r() - 0.5) * 120, ca + (r() - 0.5) * 0.4,
          150 + r() * r() * 650, 4 + r() * r() * 17, 0.22 + r() * 0.4);
    }
    for (let i = 0; i < 45; i++) ridge(r() * W, r() * H, r() * Math.PI * 2, 25 + r() * 90, 1 + r() * 3, 0.1 + r() * 0.2);
    const d = x.getImageData(0, 0, W, H).data;
    const hgt = new Float32Array(W * H);
    for (let y = 0; y < H; y++)
      for (let px = 0; px < W; px++) {
        const i = y * W + px;
        hgt[i] = d[i * 4] + n(px / 90, y / 260) * 120 + n(px / 34, y / 70) * 34;
      }
    const soft = PU.blur(hgt, W, H, 2);
    shade = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++)
      for (let px = 1; px < W - 1; px++) {
        const i = y * W + px;
        const slope = (soft[i + 1] - soft[i - 1]) + (soft[i + W] - soft[i - W]);
        shade[i] = PU.clamp(slope / 19, -1, 1) + (n(px / 2.1, y / 2.1) - 0.5) * 0.09;
      }
  }

  function lit(img, strength) {
    const c = PU.canvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    PU.cover(x, img, W, H);
    const id = x.getImageData(0, 0, W, H), d = id.data;
    for (let i = 0; i < W * H; i++) {
      const s = shade[i] * strength;
      for (let k = 0; k < 3; k++) {
        const v = d[i * 4 + k];
        d[i * 4 + k] = s > 0 ? v + (255 - v) * s * 0.5 : v * (1 + s * 0.45);
      }
    }
    x.putImageData(id, 0, 0);
    return c;
  }

  function invalidate(what) {
    if (what === 'all') shade = null;
    topCache = underCache = pulp = null;
  }

  function prepare(o) {
    if (!shade || shade.length !== W * H) buildShade();
    if (!topCache) topCache = lit(topImg || demo(false), o.relief);
    if (!underCache) underCache = lit(underImg || demo(true), o.relief * 0.35);
  }

  // Midpoint displacement gives a fibrous torn edge
  function roughen(pts, amp, r) {
    let out = pts;
    for (let pass = 0; pass < 5; pass++) {
      const next = [];
      for (let i = 0; i < out.length; i++) {
        const a = out[i], b = out[(i + 1) % out.length];
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        next.push(a);
        if (len < 4) continue;
        const off = (r() - 0.5) * Math.min(len * 0.55, amp);
        next.push({ x: (a.x + b.x) / 2 - dy / len * off, y: (a.y + b.y) / 2 + dx / len * off });
      }
      out = next;
    }
    return out;
  }

  function resample(pts, n) {
    const d = [0];
    for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const total = d[d.length - 1];
    const out = [];
    for (let k = 0, i = 1; k < n; k++) {
      const t = total * k / (n - 1);
      while (i < pts.length - 1 && d[i] < t) i++;
      const f = (t - d[i - 1]) / (d[i] - d[i - 1] || 1);
      out.push({ x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f });
    }
    return { pts: out, total };
  }

  // Turn a drag path into the outline of the missing paper
  function outline(rip, o) {
    const r = PU.rng(rip.seed);
    const half = rip.width * Math.min(W, H) / 2;
    const { pts, total } = resample(rip.path, 14);
    const left = [], right = [];
    const nearEdge = p => p.x < half || p.y < half || p.x > W - half || p.y > H - half;
    const fromEdge = nearEdge(pts[0]);
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
      const t = i / (pts.length - 1);
      const taper = fromEdge ? 1.25 - 0.3 * t : 0.3 + 0.7 * Math.min(1, t * 2.6);
      const wl = half * taper * (1 + (r() - 0.5) * o.ragged * 0.9);
      const wr = half * taper * (1 + (r() - 0.5) * o.ragged * 0.9);
      left.push({ x: p.x + nx * wl, y: p.y + ny * wl });
      right.push({ x: p.x - nx * wr, y: p.y - ny * wr });
    });
    const s = pts[0], s1 = pts[1], sl = Math.hypot(s1.x - s.x, s1.y - s.y) || 1;
    const back = fromEdge ? half * 2 : half * 0.35;
    const tail = { x: s.x - (s1.x - s.x) / sl * back, y: s.y - (s1.y - s.y) / sl * back };
    const poly = [tail, ...left, ...right.reverse()];
    const end = pts[pts.length - 1], prev = pts[pts.length - 3];
    const el = Math.hypot(end.x - prev.x, end.y - prev.y) || 1;
    return { poly, end, dir: { x: (end.x - prev.x) / el, y: (end.y - prev.y) / el }, half, total, amp: 6 + o.ragged * half * 0.55 };
  }

  function path(x, pts) {
    x.beginPath();
    pts.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
    x.closePath();
  }

  function paperTexture(x, strength) {
    const c = PU.canvas(W, H), cx = c.getContext('2d');
    const id = cx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      // offset sample so the flap creases differ from the poster's
      const v = 232 + shade[(i * 1 + W * 211 + 397) % (W * H)] * 60 * strength;
      id.data[i * 4] = v; id.data[i * 4 + 1] = v - 1; id.data[i * 4 + 2] = v - 5; id.data[i * 4 + 3] = 255;
    }
    cx.putImageData(id, 0, 0);
    return x.createPattern(c, 'no-repeat');
  }

  // The inside of torn paper: grey-white pulp full of short fibres
  function buildPulp(strength) {
    const c = PU.canvas(W, H), x = c.getContext('2d');
    const n = PU.noise(seed + 41), r = PU.rng(seed + 43);
    const id = x.createImageData(W, H);
    for (let y = 0; y < H; y++)
      for (let px = 0; px < W; px++) {
        const i = y * W + px;
        const v = 226 + (n(px / 26, y / 26) - 0.5) * 34 + (n(px / 6, y / 6) - 0.5) * 30 +
          (n(px / 1.6, y / 1.6) - 0.5) * 42 + shade[i] * 34 * strength;
        id.data[i * 4] = v + 3; id.data[i * 4 + 1] = v + 1; id.data[i * 4 + 2] = v - 5; id.data[i * 4 + 3] = 255;
      }
    x.putImageData(id, 0, 0);
    x.lineCap = 'round';
    for (let i = 0, count = W * H / 260; i < count; i++) {
      const px = r() * W, py = r() * H, a = r() * Math.PI * 2, len = 3 + r() * 11;
      x.strokeStyle = r() < 0.6 ? `rgba(255,255,252,${0.3 + r() * 0.6})` : `rgba(105,96,84,${0.1 + r() * 0.3})`;
      x.lineWidth = 0.5 + r() * 1.1;
      x.beginPath(); x.moveTo(px, py);
      x.quadraticCurveTo(px + Math.cos(a + 0.6) * len / 2, py + Math.sin(a + 0.6) * len / 2, px + Math.cos(a) * len, py + Math.sin(a) * len);
      x.stroke();
    }
    return c;
  }

  // Cut one tear into the poster, leaving an uneven band of exposed pulp
  function tear(t, g, ripSeed, fibre) {
    const r = PU.rng(ripSeed + 5), n = PU.noise(ripSeed + 11);
    const hole = roughen(g.poly, g.amp, PU.rng(ripSeed + 3));
    const out = area(hole) > 0 ? 1 : -1;
    let run = 0;
    const edge = hole.map((p, k) => {
      const prev = hole[(k + hole.length - 1) % hole.length];
      run += Math.hypot(p.x - prev.x, p.y - prev.y);
      // a normal taken over several points, so the band does not fold over itself
      const a = hole[(k + hole.length - 4) % hole.length], b = hole[(k + 4) % hole.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { p, run, nx: (b.y - a.y) / len * out, ny: -(b.x - a.x) / len * out };
    });
    // width swells and pinches along the tear, sometimes down to almost nothing
    const band = (scale, offset) => edge.map(e => {
      const swell = Math.pow(n(e.run / 75, offset), 2.2) * g.half * 0.55 + n(e.run / 13, offset + 3) * 7;
      const w = swell * scale + (r() - 0.5) * 4;
      return { x: e.p.x + e.nx * w, y: e.p.y + e.ny * w };
    });

    t.save();
    t.globalCompositeOperation = 'source-atop';
    t.fillStyle = fibre;
    // half-peeled skin, where some of the print is still hanging on
    t.globalAlpha = 0.3;
    path(t, band(1.7, 9.5)); t.fill();
    const core = band(1, 1.5);
    t.globalAlpha = 1;
    // hairline shadow where the printed skin steps down to the pulp
    t.strokeStyle = 'rgba(40,30,25,0.11)';
    t.lineWidth = 2.5;
    path(t, core); t.stroke();
    path(t, core); t.fill();
    // the sheet has thickness: shade the lip just above the hole
    [[11, 0.08], [6, 0.12], [2.5, 0.22]].forEach(([lw, alpha]) => {
      t.strokeStyle = `rgba(70,58,45,${alpha})`;
      t.lineWidth = lw;
      path(t, hole); t.stroke();
    });
    t.globalCompositeOperation = 'destination-out';
    path(t, hole); t.fill();
    // loose fibres left sticking out over the hole
    t.globalCompositeOperation = 'source-over';
    t.lineCap = 'round';
    edge.forEach(e => {
      if (r() > 0.16) return;
      const len = 2 + r() * r() * 10, lean = (r() - 0.5) * 2.6;
      const dx = -e.nx - e.ny * lean, dy = -e.ny + e.nx * lean, m = Math.hypot(dx, dy) || 1;
      t.strokeStyle = `rgba(232,228,218,${0.25 + r() * 0.5})`;
      t.lineWidth = 0.6 + r() * 1.4;
      t.beginPath();
      t.moveTo(e.p.x + e.nx * 2, e.p.y + e.ny * 2);
      const curl = (r() - 0.5) * len * 0.9;
      t.quadraticCurveTo(e.p.x + dx / m * len / 2 - dy / m * curl, e.p.y + dy / m * len / 2 + dx / m * curl, e.p.x + dx / m * len, e.p.y + dy / m * len);
      t.stroke();
    });
    t.restore();
  }

  // Paper folded back from the end of a tear, showing its blank side
  function drawFlap(x, g, rip, o, paper) {
    const length = Math.min(g.total * 0.8, g.half * 6.2) * o.flap;
    if (length < 8) return;
    const r = PU.rng(rip.seed + 99);
    const { end, dir, half } = g;
    const n = { x: -dir.y, y: dir.x };
    const at = (along, side) => ({ x: end.x - dir.x * along + n.x * side, y: end.y - dir.y * along + n.y * side });
    const fw = half * 1.12;
    const skew = (r() - 0.5) * 0.7;
    const free = [
      at(length * 0.45, fw * (1.0 + r() * 0.15)),
      at(length * (0.85 + r() * 0.3), fw * (0.55 + skew)),
      at(length * (0.62 + r() * 0.2), fw * (skew * 0.4)),
      at(length * (0.95 + r() * 0.35), -fw * (0.35 - skew)),
      at(length * 0.35, -fw * (0.95 + r() * 0.15)),
    ];
    const jag = roughen([at(0, fw), ...free, at(0, -fw)], g.amp * 0.55, r);
    // the fold itself stays smooth and bulges past the end of the tear
    const cut = jag.findIndex(p => Math.abs(p.x - at(0, -fw).x) < 0.01 && Math.abs(p.y - at(0, -fw).y) < 0.01);
    const body = cut > 0 ? jag.slice(0, cut + 1) : jag;
    const trace = () => {
      x.beginPath();
      body.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
      const c1 = at(-half * 0.26, -fw * 0.6), c2 = at(-half * 0.2, fw * 0.6), e = at(0, fw);
      x.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, e.x, e.y);
      x.closePath();
    };
    x.save();
    x.shadowColor = 'rgba(0,0,0,0.55)';
    x.shadowBlur = half * 0.45;
    x.shadowOffsetX = half * 0.22;
    x.shadowOffsetY = half * 0.34;
    x.fillStyle = paper;
    trace(); x.fill();
    x.restore();

    x.save();
    trace(); x.clip();
    x.globalCompositeOperation = 'multiply';
    const a = at(-half * 0.2, 0), b = at(length * 1.15, 0);
    const roll = x.createLinearGradient(a.x, a.y, b.x, b.y);
    [[0, '#8d8981'], [0.07, '#f4f2ec'], [0.17, '#ffffff'], [0.27, '#c9c5bd'], [0.55, '#eeebe4'], [1, '#dad6ce']]
      .forEach(([s, c]) => roll.addColorStop(s, c));
    x.fillStyle = roll; x.fillRect(0, 0, W, H);
    const p = at(length * 0.4, fw), q = at(length * 0.4, -fw);
    const across = x.createLinearGradient(p.x, p.y, q.x, q.y);
    [[0, '#d3d0c9'], [0.3, '#ffffff'], [0.75, '#f3f1ec'], [1, '#c4c0b8']].forEach(([s, c]) => across.addColorStop(s, c));
    x.fillStyle = across; x.fillRect(0, 0, W, H);
    // pinch creases running from the fold
    x.lineCap = 'round';
    for (let i = 0; i < 7; i++) {
      const s = at(-half * 0.1, (r() - 0.5) * fw * 1.6), e = at(length * (0.3 + r() * 0.6), (r() - 0.5) * fw * 1.9);
      const tone = `rgba(90,86,80,${0.1 + r() * 0.14})`;
      x.lineWidth = 3 + r() * 9;
      const bow = (r() - 0.5) * fw * 0.5;
      blurred(x, tone, 7, () => { x.beginPath(); x.moveTo(s.x, s.y); x.quadraticCurveTo((s.x + e.x) / 2 + n.x * bow, (s.y + e.y) / 2 + n.y * bow, e.x, e.y); x.stroke(); });
    }
    x.globalAlpha = 0.45;
    x.drawImage(pulp, 0, 0);
    x.globalAlpha = 1;
    // pale fibres along the torn free edge
    x.globalCompositeOperation = 'source-over';
    x.lineJoin = 'round';
    x.strokeStyle = 'rgba(250,248,242,0.3)';
    x.lineWidth = half * 0.035;
    x.beginPath();
    body.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
    x.stroke();
    x.restore();
  }

  function render(target, o) {
    prepare(o);
    target.width = W; target.height = H;
    const x = target.getContext('2d');
    const geo = rips.map(rip => outline(rip, o));

    const top = PU.canvas(W, H), t = top.getContext('2d');
    t.drawImage(topCache, 0, 0);
    if (geo.length) {
      if (!pulp) pulp = buildPulp(o.relief);
      const fibre = t.createPattern(pulp, 'no-repeat');
      geo.forEach((g, i) => tear(t, g, rips[i].seed, fibre));
    }

    if (!o.clearHoles) x.drawImage(underCache, 0, 0);
    x.save();
    x.shadowColor = 'rgba(0,0,0,0.6)';
    x.shadowBlur = 20; x.shadowOffsetX = 7; x.shadowOffsetY = 12;
    x.drawImage(top, 0, 0);
    x.restore();

    if (geo.length && o.flap > 0) {
      const paper = paperTexture(x, o.relief);
      geo.forEach((g, i) => drawFlap(x, g, rips[i], o, paper));
    }
  }

  function area(poly) {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a;
  }

  return {
    render,
    invalidate,
    size: () => [W, H],
    add(pathPts, width) { rips.push({ path: pathPts, width, seed: (Math.random() * 1e9) | 0 }); },
    undo() { rips.pop(); },
    clear() { rips = []; },
    shuffle() { seed++; rips.forEach(r => (r.seed += 101)); invalidate('all'); },
    setTop(img) { topImg = img; rips = []; resize(); invalidate('all'); },
    setUnder(img) { underImg = img; invalidate(); },
    init: resize,
  };
})();
