/* Hand-rolled SVG charts: time-series line chart + scatter.
   Specs: 2px lines, r=4 markers with 2px surface ring, hairline solid grid,
   crosshair + single tooltip listing every series at the snapped x. */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const INK = { grid: "#e1e0d9", axis: "#c3c2b7", muted: "#898781", text: "#52514e" };

  function svgEl(tag, attrs) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }

  function fmtTime(secs) {
    secs = Math.round(secs * 10) / 10;  // round first so :59.97 can't render as :60.0
    const m = Math.floor(secs / 60), s = secs - m * 60;
    const ss = s < 10 ? "0" + s.toFixed(s % 1 ? 1 : 0) : s.toFixed(s % 1 ? 1 : 0);
    return m + ":" + (ss.length === 3 ? "0" + ss : ss);
  }

  function niceTimeTicks(lo, hi, n) {
    const span = hi - lo;
    const steps = [5, 10, 15, 30, 60, 120, 300];
    let step = steps[steps.length - 1];
    for (const s of steps) { if (span / s <= n) { step = s; break; } }
    const ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
    return ticks;
  }

  let tipEl = null;
  function tip() {
    if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "viztip"; tipEl.style.display = "none"; document.body.appendChild(tipEl); }
    return tipEl;
  }
  function showTip(px, py, build) {
    const t = tip();
    t.textContent = "";
    build(t);
    t.style.display = "block";
    const r = t.getBoundingClientRect();
    let x = px + 14, y = py + 12;
    if (x + r.width > window.innerWidth - 8) x = px - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = py - r.height - 12;
    t.style.left = x + "px"; t.style.top = y + "px";
  }
  function hideTip() { if (tipEl) tipEl.style.display = "none"; }

  function tipRow(t, color, value, label) {
    const row = document.createElement("div"); row.className = "row";
    if (color) { const k = document.createElement("span"); k.className = "key"; k.style.borderTopColor = color; row.appendChild(k); }
    const b = document.createElement("b"); b.textContent = value; row.appendChild(b);
    const l = document.createElement("span"); l.className = "lbl"; l.textContent = label; row.appendChild(l);
    t.appendChild(row);
  }

  /* series: [{name, color, points:[{x: Date-ms, y: secs, meta}]}]
     opts: {yFmt, xIsDate, height, yLabel} — lower y (faster) plotted lower by
     default chart orientation (natural axis: larger time higher). */
  function lineChart(container, series, opts) {
    opts = opts || {};
    const W = 640, H = opts.height || 240;
    const M = { t: 14, r: 16, b: 26, l: 52 };
    const iw = W - M.l - M.r, ih = H - M.t - M.b;
    const pts = series.flatMap(s => s.points);
    if (!pts.length) return;
    let xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    let x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (opts.xYear) { x0 -= 86400e3 * 120; x1 += 86400e3 * 120; }
    if (x0 === x1) { x0 -= 86400e3 * 5; x1 += 86400e3 * 5; }
    const ypad = Math.max((y1 - y0) * 0.12, 3);
    y0 -= ypad; y1 += ypad;
    const X = x => M.l + (x - x0) / (x1 - x0) * iw;
    const Y = y => M.t + (y1 - y) / (y1 - y0) * ih;

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });

    const yFmt = opts.yFmt || fmtTime;
    for (const v of niceTimeTicks(y0, y1, 5)) {
      svg.appendChild(svgEl("line", { x1: M.l, x2: W - M.r, y1: Y(v), y2: Y(v), stroke: INK.grid, "stroke-width": 1 }));
      const t = svgEl("text", { x: M.l - 6, y: Y(v) + 3.5, "text-anchor": "end", fill: INK.muted, "font-size": 11, "font-family": "system-ui,sans-serif" });
      t.textContent = yFmt(v); svg.appendChild(t);
    }
    // x ticks: months (or whole years for multi-season charts)
    const months = [];
    if (opts.xYear) {
      for (let y = new Date(x0).getFullYear(); y <= new Date(x1).getFullYear(); y++) months.push(Date.parse(y + "-07-01T12:00:00"));
    } else {
      const d = new Date(x0); d.setDate(1);
      for (; d.getTime() <= x1; d.setMonth(d.getMonth() + 1)) if (d.getTime() >= x0) months.push(d.getTime());
    }
    for (const mx of months) {
      const t = svgEl("text", { x: X(mx), y: H - 8, "text-anchor": "middle", fill: INK.muted, "font-size": 11, "font-family": "system-ui,sans-serif" });
      t.textContent = opts.xYear ? String(new Date(mx).getFullYear()) : new Date(mx).toLocaleDateString("en-US", { month: "short" });
      svg.appendChild(t);
    }
    svg.appendChild(svgEl("line", { x1: M.l, x2: W - M.r, y1: M.t + ih, y2: M.t + ih, stroke: INK.axis, "stroke-width": 1 }));

    const cross = svgEl("line", { x1: 0, x2: 0, y1: M.t, y2: M.t + ih, stroke: INK.axis, "stroke-width": 1, visibility: "hidden" });
    svg.appendChild(cross);

    for (const s of series) {
      const sorted = s.points.slice().sort((a, b) => a.x - b.x);
      if (sorted.length > 1) {
        const dPath = sorted.map((p, i) => (i ? "L" : "M") + X(p.x).toFixed(1) + " " + Y(p.y).toFixed(1)).join(" ");
        svg.appendChild(svgEl("path", { d: dPath, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round", "stroke-dasharray": s.dash || "none" }));
      }
      for (const p of sorted) {
        svg.appendChild(svgEl("circle", { cx: X(p.x), cy: Y(p.y), r: 4, fill: s.color, stroke: "#ffffff", "stroke-width": 2 }));
        if (p.flag) {
          const t = svgEl("text", { x: X(p.x), y: Y(p.y) - 8, "text-anchor": "middle", fill: INK.muted, "font-size": 9, "font-family": "system-ui,sans-serif" });
          t.textContent = p.flag; svg.appendChild(t);
        }
      }
    }

    // hover: snap to nearest x over union of points
    const allX = [...new Set(pts.map(p => p.x))].sort((a, b) => a - b);
    svg.addEventListener("pointermove", ev => {
      const rect = svg.getBoundingClientRect();
      const mx = (ev.clientX - rect.left) / rect.width * W;
      const dataX = x0 + (mx - M.l) / iw * (x1 - x0);
      let best = allX[0];
      for (const x of allX) if (Math.abs(x - dataX) < Math.abs(best - dataX)) best = x;
      cross.setAttribute("x1", X(best)); cross.setAttribute("x2", X(best));
      cross.setAttribute("visibility", "visible");
      showTip(ev.clientX, ev.clientY, t => {
        const hx = document.createElement("div"); hx.className = "tt-x";
        hx.textContent = new Date(best).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
        t.appendChild(hx);
        for (const s of series) {
          for (const p of s.points) if (p.x === best) {
            tipRow(t, s.color, yFmt(p.y), (p.label || s.name) + (p.tags && p.tags.length ? " · " + p.tags.join(",") : ""));
          }
        }
      });
    });
    svg.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });

    container.appendChild(svg);
    if (series.length > 1) {
      const leg = document.createElement("div"); leg.className = "legend";
      for (const s of series) {
        const item = document.createElement("span");
        const k = document.createElement("span"); k.className = "key"; k.style.borderTopColor = s.color; if (s.dash) k.style.borderTopStyle = "dashed";
        item.appendChild(k); item.appendChild(document.createTextNode(s.name));
        leg.appendChild(item);
      }
      container.appendChild(leg);
    }
  }

  /* scatter: points [{x,y,label,sub,color}] with nearest-point hover */
  function scatter(container, points, opts) {
    opts = opts || {};
    const W = 640, H = opts.height || 320;
    const M = { t: 14, r: 16, b: 40, l: 56 };
    const iw = W - M.l - M.r, ih = H - M.t - M.b;
    if (!points.length) return;
    let x0 = Math.min(...points.map(p => p.x)), x1 = Math.max(...points.map(p => p.x));
    let y0 = Math.min(...points.map(p => p.y)), y1 = Math.max(...points.map(p => p.y));
    const xp = (x1 - x0) * 0.06 || 1, yp = (y1 - y0) * 0.08 || 1;
    x0 -= xp; x1 += xp; y0 -= yp; y1 += yp;
    const X = x => M.l + (x - x0) / (x1 - x0) * iw;
    const Y = y => M.t + (y1 - y) / (y1 - y0) * ih;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
    const xFmt = opts.xFmt || fmtTime, yFmt = opts.yFmt || fmtTime;

    for (const v of niceTimeTicks(y0, y1, 5)) {
      svg.appendChild(svgEl("line", { x1: M.l, x2: W - M.r, y1: Y(v), y2: Y(v), stroke: INK.grid, "stroke-width": 1 }));
      const t = svgEl("text", { x: M.l - 6, y: Y(v) + 3.5, "text-anchor": "end", fill: INK.muted, "font-size": 11, "font-family": "system-ui,sans-serif" });
      t.textContent = yFmt(v); svg.appendChild(t);
    }
    for (const v of niceTimeTicks(x0, x1, 6)) {
      svg.appendChild(svgEl("line", { y1: M.t, y2: M.t + ih, x1: X(v), x2: X(v), stroke: INK.grid, "stroke-width": 1 }));
      const t = svgEl("text", { y: H - 22, x: X(v), "text-anchor": "middle", fill: INK.muted, "font-size": 11, "font-family": "system-ui,sans-serif" });
      t.textContent = xFmt(v); svg.appendChild(t);
    }
    if (opts.xLabel) {
      const t = svgEl("text", { x: M.l + iw / 2, y: H - 6, "text-anchor": "middle", fill: INK.text, "font-size": 11.5, "font-family": "system-ui,sans-serif" });
      t.textContent = opts.xLabel; svg.appendChild(t);
    }
    if (opts.yLabel) {
      const t = svgEl("text", { x: 12, y: M.t + ih / 2, fill: INK.text, "font-size": 11.5, "font-family": "system-ui,sans-serif", transform: `rotate(-90 12 ${M.t + ih / 2})`, "text-anchor": "middle" });
      t.textContent = opts.yLabel; svg.appendChild(t);
    }

    if (opts.diagonal) {
      const lo = Math.max(x0, y0), up = Math.min(x1, y1);
      if (up > lo) svg.appendChild(svgEl("line", { x1: X(lo), y1: Y(lo), x2: X(up), y2: Y(up), stroke: INK.axis, "stroke-width": 1, "stroke-dasharray": "4 4" }));
    }
    const hi = svgEl("circle", { r: 6.5, fill: "none", stroke: "#1a1a18", "stroke-width": 1.5, visibility: "hidden" });
    for (const p of points) {
      svg.appendChild(svgEl("circle", { cx: X(p.x), cy: Y(p.y), r: 4, fill: p.color || "#000", "fill-opacity": .8, stroke: "#ffffff", "stroke-width": 1.5 }));
    }
    svg.appendChild(hi);

    svg.addEventListener("pointermove", ev => {
      const rect = svg.getBoundingClientRect();
      const mx = (ev.clientX - rect.left) / rect.width * W;
      const my = (ev.clientY - rect.top) / rect.height * H;
      let best = null, bd = Infinity;
      for (const p of points) {
        const dx = X(p.x) - mx, dy = Y(p.y) - my, d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = p; }
      }
      if (best && bd < 40 * 40) {
        hi.setAttribute("cx", X(best.x)); hi.setAttribute("cy", Y(best.y)); hi.setAttribute("visibility", "visible");
        showTip(ev.clientX, ev.clientY, t => {
          const hx = document.createElement("div"); hx.className = "tt-x"; hx.textContent = best.label || "";
          t.appendChild(hx);
          tipRow(t, best.color || "#000", xFmt(best.x) + " / " + yFmt(best.y), best.sub || "");
        });
      } else { hi.setAttribute("visibility", "hidden"); hideTip(); }
    });
    svg.addEventListener("pointerleave", () => { hi.setAttribute("visibility", "hidden"); hideTip(); });
    container.appendChild(svg);
  }

  window.VIZ = { lineChart, scatter, fmtTime };
})();
