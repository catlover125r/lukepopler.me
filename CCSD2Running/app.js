/* CCS D2 Running Reference — application. Plain JS, no framework.
   All names/labels from the dataset are inserted with textContent. */
(function () {
"use strict";
const RAW = window.CCS_DATA;
const fmtT = VIZ.fmtTime;
const SERIES = ["#000000", "#000000", "#000000", "#000000"];
const DASH = ["", "7 4", "2 3", "10 3 2 3"];
const CUR = RAW.curYear;
const TAG_TITLES = {
  PR: "Best mark of the season on this course and distance (off-day races excluded)",
  OFF: "Off-day: far slower than this athlete's own form that season, beyond the meet-wide norm",
};

/* ---------------- data model ---------------- */
const D = { athletes: new Map(), meets: RAW.meets, courses: new Map(), schools: RAW.schools,
            xc: [], races: new Map(), fc: RAW.forecast };
for (const c of RAW.courses) D.courses.set(c.course_id, c);
for (const a of RAW.athletes) { a.xcRs = []; D.athletes.set(a.id, a); }
RAW.meets.forEach((m, i) => { m.idx = i; m.ts = Date.parse(m.date + "T12:00:00"); });
const meetById = new Map(RAW.meets.map(m => [m.id, m]));
const YEARS = [...new Set(RAW.meets.map(m => m.year))].sort((x, y) => y - x);

for (const row of RAW.xc) {
  const [aid, mi, div, lvl, place, time, secs, flags, dist] = row;
  const m = RAW.meets[mi], a = D.athletes.get(aid);
  const r = { a, m, div, lvl, place, time, secs, flags, dist: dist || null, year: m.year,
              course: m.course_id ? D.courses.get(m.course_id) : null };
  r.courseKey = m.course_id && dist ? m.course_id + "|" + dist : null;
  D.xc.push(r); a.xcRs.push(r);
  const rk = "xc|" + m.idx + "|" + a.g + "|" + div;
  (D.races.get(rk) || D.races.set(rk, []).get(rk)).push(r);
}
for (const a of D.athletes.values()) a.xcRs.sort((x, y) => x.m.ts - y.m.ts);
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const schoolSlug = new Map(D.schools.map(s => [slugify(s), s]));

const courseKeys = new Map();   // key -> {course, dist, n}
for (const r of D.xc) if (r.courseKey) {
  const e = courseKeys.get(r.courseKey) || { course: r.course, dist: r.dist, n: 0 };
  e.n++; courseKeys.set(r.courseKey, e);
}
function bestOf(rows) { let b = null; for (const r of rows) if (!b || r.secs < b.secs) b = r; return b; }
/* best result on a course key; yr = a season, or null for career */
function bestXC(a, ck, yr) {
  return bestOf(a.xcRs.filter(r => r.courseKey === ck && (yr == null || r.year === yr)));
}
const CS_KEY = "crystal_springs|2.95";
const classOf = a => a.cls ? "’" + String(a.cls).slice(2) : "";
const active = a => a.yrs.includes(CUR);
function fmtDate(ts) { return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" }); }
function fmtDateY(ts) { return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }
function pace(secs, mi) { return fmtT(secs / mi) + "/mi"; }
const genderName = g => g === "M" ? "Boys" : "Girls";
const pct = (p, d = 0) => p >= 0.9995 ? "100%" : p < 0.0005 ? "0%" : (p * 100).toFixed(p < 0.095 && d === 0 ? 1 : d) + "%";
const ordinal = n => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

/* forecast lookups */
const FC = D.fc || null;
const fcAth = new Map();      // aid -> {g, team, runner, rank, indiv}
const fcTeam = new Map();     // "g|team" -> {t, rank}
if (FC) for (const g of ["M", "F"]) {
  FC[g].teams.forEach((t, i) => {
    fcTeam.set(g + "|" + t.team, { t, rank: i + 1, g });
    t.runners.forEach(ru => { if (ru.aid) fcAth.set(ru.aid, { g, team: t, runner: ru, scoring: t.runners.indexOf(ru) < 5 }); });
  });
  FC[g].indiv.forEach((iv, i) => { if (iv.aid) { const e = fcAth.get(iv.aid) || { g }; e.indiv = iv; e.irank = i + 1; fcAth.set(iv.aid, e); } });
}

/* ---------------- DOM helpers ---------------- */
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    if (k === "class") e.className = attrs[k];
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), attrs[k]);
    else e.setAttribute(k, attrs[k]);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null) continue;
    e.appendChild(typeof k === "string" ? document.createTextNode(k) : k);
  }
  return e;
}
const linkA = a => el("a", { href: "#/athlete/" + a.id }, a.n);
const linkS = s => el("a", { href: "#/team/" + slugify(s) }, s);
const linkM = m => el("a", { href: "#/meet/" + m.id }, m.name + (m.year !== CUR ? " " + m.year : ""));
function tags(flags, skip) {
  return (flags || []).filter(f => !(skip || []).includes(f))
    .map(f => el("span", { class: "tag " + f, title: TAG_TITLES[f] || f }, f));
}
function cellSortVal(txt) {
  txt = txt.trim();
  if (!txt || txt === "—") return null;
  const t = txt.match(/^(\d+):(\d\d(?:\.\d+)?)/);
  if (t) return +t[1] * 60 + +t[2];
  const n = txt.replace("−", "-").replace(/^#/, "").match(/^-?\d+(?:\.\d+)?/);
  if (n) return parseFloat(n[0]);
  return txt.toLowerCase();
}
function cmpSortVals(a, b, dir) {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  if (typeof a !== typeof b) return typeof a === "number" ? -1 : 1;
  if (typeof a === "number") return (a - b) * dir;
  return a < b ? -dir : a > b ? dir : 0;
}
function table(cols, rows, caption) {
  const t = el("table", { class: "data" });
  if (caption) t.appendChild(el("caption", null, caption));
  const tr = el("tr");
  const ths = cols.map(c => el("th", { class: c.cls || "" }, c.h));
  for (const th of ths) tr.appendChild(th);
  t.appendChild(el("thead", null, tr));
  const tb = el("tbody");
  for (const r of rows) {
    const tre = el("tr");
    for (const c of cols) tre.appendChild(el("td", { class: c.cls || "", style: c.style ? c.style(r) : null }, c.cell(r)));
    tb.appendChild(tre);
  }
  t.appendChild(tb);
  ths.forEach((th, i) => {
    if (!cols[i].h) return;
    th.classList.add("sortable");
    th.title = "Sort by " + cols[i].h;
    th.addEventListener("click", () => {
      const dir = th.classList.contains("sort-asc") ? -1 : 1;
      for (const o of ths) o.classList.remove("sort-asc", "sort-desc");
      th.classList.add(dir === 1 ? "sort-asc" : "sort-desc");
      [...tb.children]
        .map((tre, idx) => [tre, cellSortVal(tre.children[i].textContent), idx])
        .sort((x, y) => cmpSortVals(x[1], y[1], dir) || x[2] - y[2])
        .forEach(([tre]) => tb.appendChild(tre));
    });
  });
  return el("div", { class: "tw" }, t);
}
function chartCard(title, sub) {
  const body = el("div");
  const card = el("div", { class: "chartcard" },
    el("div", { class: "chead" }, el("span", null, title), sub ? el("span", { class: "csub" }, sub) : null), body);
  return { card, body };
}
function seg(options, current, onpick) {
  const s = el("span", { class: "seg" });
  for (const o of options) s.appendChild(el("button", { class: o.v === current ? "on" : "", onclick: () => onpick(o.v) }, o.label));
  return s;
}
function courseLabel(ck) {
  const e = courseKeys.get(ck);
  if (!e) return ck;
  return e.course.name.replace(/ (Cross Country|XC) Course$/i, "").replace(/ Course$/i, "") + " (" + e.dist + " mi)";
}
const select = (opts, cur, on) => el("select", { onchange: e => on(e.target.value) },
  opts.map(([v, l]) => { const o = el("option", { value: v }, l); if (String(v) === String(cur)) o.selected = true; return o; }));
const schoolSel = (cur, on) => select([["", "All"], ...D.schools.map(s => [s, s])], cur, on);
const yearSel = (cur, on, allLabel) => select([["all", allLabel || "All years"], ...YEARS.map(y => [y, String(y)])], cur, on);

/* ---------------- head-to-head ---------------- */
const raceKey = r => "xc|" + r.m.idx + "|" + r.a.g + "|" + r.div;
function rivals(a) {
  const rec = new Map();
  for (const r of a.xcRs) {
    for (const o of D.races.get(raceKey(r)) || []) {
      if (o.a === a) continue;
      const e = rec.get(o.a.id) || { opp: o.a, w: 0, l: 0, n: 0 };
      e.n++;
      if (r.secs < o.secs) e.w++; else if (o.secs < r.secs) e.l++;
      rec.set(o.a.id, e);
    }
  }
  return [...rec.values()].filter(e => e.n >= 2 && e.opp.s !== a.s && e.opp.yrs.includes(CUR))
    .sort((x, y) => y.n - x.n || y.w - x.w).slice(0, 12);
}

/* ---------------- boards ---------------- */
function courseBoard(ck, g, filt) {
  filt = filt || {};
  const out = [];
  for (const a of D.athletes.values()) {
    if (a.g !== g) continue;
    if (filt.school && a.s !== filt.school) continue;
    if (filt.cls && a.cls !== filt.cls) continue;
    const b = bestXC(a, ck, filt.yr == null ? null : filt.yr);
    if (b) out.push(b);
  }
  return out.sort((x, y) => x.secs - y.secs);
}
const rankIn = (list, secs) => { let i = 0; for (const r of list) if (r.secs < secs) i++; return i + 1; };

/* improvement: first race vs best later race of one season, same course */
function improvements(g, yr) {
  const out = [];
  for (const a of D.athletes.values()) {
    if (g && a.g !== g) continue;
    const ctxs = new Map();
    for (const r of a.xcRs) if (r.year === yr && r.courseKey && !r.flags.includes("OFF") && !(r.m.weather && r.m.weather.tempF >= 80))
      (ctxs.get(r.courseKey) || ctxs.set(r.courseKey, []).get(r.courseKey)).push(r);
    for (const [ck, rows] of ctxs) {
      if (rows.length < 2) continue;
      const first = rows[0], best = bestOf(rows);
      if (best.m.ts <= first.m.ts || best === first) continue;
      const drop = first.secs - best.secs;
      if (drop > 0) out.push({ a, ck, first, best, drop, pct: drop / first.secs * 100 });
    }
  }
  return out.sort((x, y) => y.pct - x.pct);
}
/* year-over-year best on one course key for returning athletes */
function yoy(g, ck, y0, y1) {
  const out = [];
  for (const a of D.athletes.values()) {
    if (a.g !== g) continue;
    const b0 = bestXC(a, ck, y0), b1 = bestXC(a, ck, y1);
    if (b0 && b1) out.push({ a, b0, b1, d: b0.secs - b1.secs, pct: (b0.secs - b1.secs) / b0.secs * 100 });
  }
  return out.sort((x, y) => y.pct - x.pct);
}

/* ---------------- pages ---------------- */
const main = document.getElementById("main");
function setPage(title, ...nodes) {
  main.textContent = "";
  for (const n of nodes.flat(Infinity)) if (n) main.appendChild(n);
  document.title = (title ? title + " — " : "") + "CCS D2 Running Reference";
  window.scrollTo(0, 0);
}
const pageState = {};

/* ----- forecast building blocks ----- */
const heat = p => p > 0.0005 ? "background:rgba(0,0,0," + Math.min(0.85, 0.08 + p * 0.9).toFixed(2) + ");" + (p > 0.45 ? "color:#fff;" : "") : "";
function forecastTable(g, limit) {
  const F = FC[g];
  const rows = F.teams.map((t, i) => ({ t, rank: i + 1 })).slice(0, limit || 99);
  return table([
    { h: "#", cls: "num", cell: r => String(r.rank) },
    { h: "Team", cell: r => linkS(r.t.team) },
    { h: "League", cls: "ctr", cell: r => r.t.league || "—" },
    { h: "Win", cls: "num", cell: r => pct(r.t.p1) },
    { h: "Top 3", cls: "num", cell: r => pct(r.t.p3) },
    { h: "Top 5", cls: "num", cell: r => pct(r.t.p5) },
    { h: "Exp. place", cls: "num", cell: r => r.t.exp.toFixed(1) },
    { h: "Median pts", cls: "num", cell: r => r.t.med + " (" + r.t.q10 + "–" + r.t.q90 + ")" },
  ], rows, genderName(g) + " — simulated team finish (20,000 runs)");
}
function placeGrid(g) {
  const F = FC[g], n = Math.min(10, F.teams.length);
  const cols = [{ h: "Team", cell: t => linkS(t.team) }];
  for (let i = 0; i < n; i++) cols.push({ h: ordinal(i + 1), cls: "num", style: t => heat(t.dist[i]), cell: t => pct(t.dist[i]) });
  return table(cols, F.teams.slice(0, 12), genderName(g) + " — probability of each finishing place (top 12 teams)");
}
function indivTable(g, limit) {
  const rows = FC[g].indiv.slice(0, limit || 40);
  return table([
    { h: "#", cls: "num", cell: r => String(rows.indexOf(r) + 1) },
    { h: "Athlete", cell: r => r.aid ? linkA({ id: r.aid, n: r.n }) : r.n },
    { h: "Team", cell: r => linkS(r.team) },
    { h: "Gr", cls: "ctr", cell: r => String(r.gr) },
    { h: "Projected", cls: "num", cell: r => fmtT(r.P) },
    { h: "Median pl.", cls: "num", cell: r => r.med + " (" + r.q10 + "–" + r.q90 + ")" },
    { h: "Win", cls: "num", cell: r => pct(r.p1) },
    { h: "Top 10", cls: "num", cell: r => pct(r.p10) },
    { h: "Top 25", cls: "num", cell: r => pct(r.p25) },
  ], rows, genderName(g) + " — individual projections (Crystal Springs, 2.95 mi)");
}

/* ----- home ----- */
function pageHome() {
  const cur = D.meets.filter(m => m.year === CUR);
  const nAth = [...D.athletes.values()].filter(active).length;
  const nRes = D.xc.filter(r => r.year === CUR).length;
  const stats = el("div", { class: "statrow" },
    el("div", { class: "stat" }, el("div", { class: "lbl" }, "Teams"), el("div", { class: "val" }, String(D.schools.length))),
    el("div", { class: "stat" }, el("div", { class: "lbl" }, CUR + " athletes"), el("div", { class: "val" }, nAth.toLocaleString())),
    el("div", { class: "stat" }, el("div", { class: "lbl" }, CUR + " results"), el("div", { class: "val" }, nRes.toLocaleString())),
    el("div", { class: "stat" }, el("div", { class: "lbl" }, "Meets"), el("div", { class: "val" }, String(D.meets.length), el("small", null, " since " + YEARS[YEARS.length - 1]))));
  function miniBoard(title, rows, href) {
    rows = rows.slice(0, 5);
    rows.forEach((r, i) => r._rk = i + 1);
    return table([
      { h: "#", cls: "num", cell: r => String(r._rk) },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Team", cell: r => linkS(r.a.s) },
      { h: "Time", cls: "num", cell: r => r.time },
    ], rows, el("a", { href }, title));
  }
  const fcBlock = FC ? el("div", { class: "cols" },
    el("div", null, forecastTable("M", 6)), el("div", null, forecastTable("F", 6))) : null;
  const boards = el("div", { class: "cols" },
    el("div", null, miniBoard("Boys — Crystal Springs " + CUR + " top 5", courseBoard(CS_KEY, "M", { yr: CUR }), "#/course/crystal_springs")),
    el("div", null, miniBoard("Girls — Crystal Springs " + CUR + " top 5", courseBoard(CS_KEY, "F", { yr: CUR }), "#/course/crystal_springs")));
  const recent = cur.slice().sort((a, b) => b.ts - a.ts).slice(0, 8);
  const meetsT = table([
    { h: "Date", cell: m => fmtDateY(m.ts) },
    { h: "Meet", cell: m => linkM(m) },
    { h: "Type", cell: m => m.type },
  ], recent, el("a", { href: "#/meets" }, "Latest meets"));
  const imps = improvements(null, CUR).slice(0, 8);
  imps.forEach((r, i) => r._rk = i + 1);
  const impT = table([
    { h: "#", cls: "num", cell: r => String(r._rk) },
    { h: "Athlete", cell: r => linkA(r.a) },
    { h: "Team", cell: r => linkS(r.a.s) },
    { h: "First → Best", cls: "num", cell: r => r.first.time + " → " + r.best.time },
    { h: "Drop", cls: "num", cell: r => "−" + r.drop.toFixed(1) + "s" },
  ], imps, el("a", { href: "#/trends" }, "Biggest in-season drops"));

  setPage("",
    stats,
    FC ? el("h3", null, el("a", { href: "#/forecast" }, "CCS Championships forecast →")) : null,
    fcBlock, boards,
    el("div", { class: "cols" }, el("div", null, meetsT), el("div", null, impT)));
}

/* ----- forecast page ----- */
function pageForecast() {
  if (!FC) return setPage("Forecast", el("h2", null, "Forecast"), el("p", null, "No forecast loaded."));
  const st = pageState.fc = pageState.fc || { g: "M" };
  const body = el("div");
  function render() {
    const F = FC[st.g];
    body.textContent = "";
    body.appendChild(forecastTable(st.g));
    body.appendChild(el("p", { class: "note" },
      "“Median pts” is the median simulated 5-runner score with the 10th–90th percentile range in parentheses (lower is better). " +
      "Teams need five runners to score; " + F.nteams + " teams and " + F.nrunners + " runners are in the model."));
    body.appendChild(placeGrid(st.g));
    const atl = F.teams.filter(t => t.lf != null).sort((x, y) => x.lf - y.lf);
    body.appendChild(table([
      { h: "Team", cell: t => linkS(t.team) },
      { h: "League final, top 5", cls: "num", cell: t => fmtT(t.lf) },
      { h: "Under at-large standard", cls: "ctr", cell: t => t.atlarge ? "Yes" : "No" },
    ], atl, "League-final team totals (raw, as run)"));
    body.appendChild(indivTable(st.g, 40));
  }
  setPage("Forecast",
    el("h2", null, "CCS Division II forecast"),
    el("div", { class: "controls" }, seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; render(); })),
    body);
  render();
}

/* ----- athletes index ----- */
function pageAthletes() {
  const st = pageState.athletes = pageState.athletes || { g: "M", school: "", cls: "", yr: String(CUR), q: "" };
  const countEl = el("span", { class: "note" });
  const holder = el("div");
  function render() {
    const q = st.q.trim().toLowerCase();
    const yr = st.yr === "all" ? null : +st.yr;
    const rows = [...D.athletes.values()].filter(a => a.g === st.g && (!st.school || a.s === st.school) &&
      (!st.cls || a.cls === +st.cls) && (yr == null || a.yrs.includes(yr)) && (!q || a.n.toLowerCase().includes(q)));
    for (const a of rows) { a._cur = bestXC(a, CS_KEY, yr); a._car = bestXC(a, CS_KEY, null); }
    rows.sort((x, y) => {
      if (x._cur && y._cur) return x._cur.secs - y._cur.secs;
      if (x._cur) return -1; if (y._cur) return 1;
      if (x._car && y._car) return x._car.secs - y._car.secs;
      return x.n.localeCompare(y.n);
    });
    const cols = [
      { h: "Athlete", cell: a => linkA(a) },
      { h: "Team", cell: a => linkS(a.s) },
      { h: "Class", cls: "ctr", cell: a => classOf(a) || "—" },
      { h: "Seasons", cls: "ctr", cell: a => a.yrs.map(y => String(y).slice(2)).join(", ") },
      { h: "Races" + (yr ? " " + yr : ""), cls: "num", cell: a => String(a.xcRs.filter(r => yr == null || r.year === yr).length) },
      { h: "Crystal Springs " + (yr || "career"), cls: "num", cell: a => a._cur ? a._cur.time : "—" },
      { h: "CS career best", cls: "num", cell: a => a._car ? a._car.time : "—" },
    ];
    holder.textContent = "";
    holder.appendChild(table(cols, rows.slice(0, 600)));
    countEl.textContent = rows.length + " athletes" + (rows.length > 600 ? " (first 600 shown — narrow the filters)" : "");
  }
  setPage("Athletes", el("h2", null, "Athletes"),
    el("div", { class: "controls" },
      seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; pageAthletes(); }),
      el("label", null, "Team "), schoolSel(st.school, v => { st.school = v; render(); }),
      el("label", null, "Season "), yearSel(st.yr, v => { st.yr = v; render(); }),
      el("label", null, "Class "), select([["", "All"], ...[CUR + 1, CUR + 2, CUR + 3, CUR + 4].map(c => [c, "’" + String(c).slice(2)])], st.cls, v => { st.cls = v; render(); }),
      el("input", { type: "text", placeholder: "filter by name…", value: st.q, oninput: e => { st.q = e.target.value; render(); } }),
      countEl),
    holder);
  render();
}

/* ----- athlete page ----- */
function pageAthlete(id) {
  const a = D.athletes.get(id);
  if (!a) return setPage("Not found", el("h2", null, "Athlete not found"));
  const prRows = [];
  const myKeys = new Set(a.xcRs.map(r => r.courseKey).filter(Boolean));
  for (const [ck, e] of [...courseKeys.entries()].sort((x, y) => y[1].n - x[1].n)) {
    if (!myKeys.has(ck)) continue;
    for (const yr of [...new Set(a.xcRs.filter(r => r.courseKey === ck).map(r => r.year))].sort((x, y) => y - x)) {
      const b = bestXC(a, ck, yr);
      const board = courseBoard(ck, a.g, { yr });
      prRows.push({ ck, yr, best: b, rank: rankIn(board, b.secs), total: board.length });
    }
  }
  const prT = table([
    { h: "Course", cell: r => courseLabel(r.ck) },
    { h: "Season", cls: "ctr", cell: r => String(r.yr) },
    { h: "Best", cls: "num", cell: r => el("b", null, r.best.time) },
    { h: "Meet", cell: r => linkM(r.best.m) },
    { h: "Date", cell: r => fmtDate(r.best.m.ts) },
    { h: "Rank that season", cls: "num", cell: r => "#" + r.rank + " of " + r.total },
  ], prRows, "Season bests by course");

  const charts = [];
  const groups = new Map();
  for (const r of a.xcRs) if (r.courseKey) {
    const k = r.courseKey + "|" + r.year;
    (groups.get(k) || groups.set(k, []).get(k)).push(r);
  }
  for (const [k, rows] of [...groups.entries()].sort((x, y) => y[0].split("|")[2] - x[0].split("|")[2])) {
    if (rows.length < 2) continue;
    const [cid, d, yr] = k.split("|");
    const { card, body } = chartCard(courseLabel(cid + "|" + d) + " — " + yr, "same course and distance — times comparable");
    VIZ.lineChart(body, [{ name: courseLabel(cid + "|" + d), color: SERIES[1],
      points: rows.map(r => ({ x: r.m.ts, y: r.secs, label: r.m.name, tags: r.flags, flag: r.flags.includes("PR") ? "PR" : null })) }]);
    charts.push(card);
  }
  /* career on Crystal Springs, one point per season */
  const csBy = [...new Set(a.xcRs.filter(r => r.courseKey === CS_KEY).map(r => r.year))].sort();
  let career = null;
  if (csBy.length >= 2) {
    const { card, body } = chartCard("Crystal Springs career", "season best each year (hover for the meet)");
    VIZ.lineChart(body, [{ name: "Season best", color: SERIES[0],
      points: csBy.map(y => { const b = bestXC(a, CS_KEY, y); return { x: Date.parse(y + "-07-01T12:00:00"), y: b.secs, label: y + " · " + b.m.name }; }) }],
      { xYear: true });
    career = card;
  }

  let fcBox = null;
  const f = fcAth.get(a.id);
  if (f && (f.runner || f.indiv)) {
    const rows = [];
    if (f.runner) {
      rows.push(["Team forecast", linkS(f.team.team), " — " + (fcTeam.get(a.g + "|" + f.team.team).rank) + ordinal0(fcTeam.get(a.g + "|" + f.team.team).rank) + " in the simulation, " + pct(f.team.p3) + " top-3 chance"]);
      rows.push(["Projected CCS time", fmtT(f.runner.P), (f.scoring ? " — one of the team’s five scorers in the model" : " — a displacer in the model")]);
      rows.push(["Built from", "League final " + fmtT(f.runner.L || 0) + (f.runner.L ? "" : " (none)"), f.runner.SB ? " · best adjusted Crystal Springs race " + fmtT(f.runner.SB) : ""]);
    }
    if (f.indiv) rows.push(["Individual odds", "median place " + f.indiv.med + " (" + f.indiv.q10 + "–" + f.indiv.q90 + ")",
      " — win " + pct(f.indiv.p1) + ", top 10 " + pct(f.indiv.p10) + ", top 25 " + pct(f.indiv.p25)]);
    fcBox = el("div", { class: "chartcard" },
      el("div", { class: "chead" }, el("span", null, "CCS forecast"), el("span", { class: "csub" }, el("a", { href: "#/forecast" }, "full forecast →"))),
      el("div", { style: "padding:8px 12px;font-size:13px;line-height:1.7" },
        rows.map(([k, v, tail]) => el("div", null, el("span", { class: "note", style: "display:inline-block;min-width:130px" }, k), el("b", null, v), tail || ""))));
  }

  const riv = rivals(a);
  const rivT = riv.length ? table([
    { h: "Rival", cell: r => linkA(r.opp) },
    { h: "Team", cell: r => linkS(r.opp.s) },
    { h: "Met", cls: "num", cell: r => String(r.n) },
    { h: "Record", cls: "num", cell: r => r.w + "–" + r.l },
    { h: "", cell: r => el("a", { href: "#/compare/" + a.id + "+" + r.opp.id }, "compare") },
  ], riv, "Head-to-head (same race, other teams, met 2+ times, still active)") : null;

  const log = a.xcRs.slice().sort((x, y) => y.m.ts - x.m.ts);
  const logT = table([
    { h: "Date", cell: r => fmtDateY(r.m.ts) },
    { h: "Meet", cell: r => linkM(r.m) },
    { h: "Race", cell: r => r.div + (r.dist ? " (" + r.dist + " mi)" : "") },
    { h: "Pl", cls: "num", cell: r => r.place ? String(r.place) : "—" },
    { h: "Time", cls: "num", cell: r => [el("b", null, r.time), tags(r.flags)] },
    { h: "Pace", cls: "num", cell: r => r.dist ? pace(r.secs, r.dist) : "" },
  ], log, "Race log — " + log.length + " results");

  setPage(a.n,
    el("div", { class: "crumbs" }, el("a", { href: "#/athletes" }, "Athletes"), " › "),
    el("h2", null, a.n),
    fcBox, prT, career, charts, rivT, logT);
}
function ordinal0(n) { return ordinal(n).replace(/^\d+/, ""); }

/* ----- teams ----- */
function pageTeams() {
  const rows = D.schools.map(s => ({
    s,
    n: [...D.athletes.values()].filter(a => a.s === s && active(a)).length,
    fm: FC ? fcTeam.get("M|" + s) : null, ff: FC ? fcTeam.get("F|" + s) : null }));
  const fcell = f => f ? "#" + f.rank + " · win " + pct(f.t.p1) : "—";
  setPage("Teams", el("h2", null, "Teams"),
    table([
      { h: "Team", cell: r => linkS(r.s) },
      { h: CUR + " athletes", cls: "num", cell: r => String(r.n) },
      { h: "Boys forecast", cls: "num", cell: r => fcell(r.fm) },
      { h: "Girls forecast", cls: "num", cell: r => fcell(r.ff) },
    ], rows));
}

function pageTeam(slugName) {
  const school = schoolSlug.get(slugName);
  if (!school) return setPage("Not found", el("h2", null, "Team not found"));
  const st = pageState.team = pageState.team || { g: "M", yr: String(CUR) };
  const body = el("div");
  function render() {
    const yr = st.yr === "all" ? null : +st.yr;
    const aths = [...D.athletes.values()].filter(a => a.s === school && a.g === st.g);
    const nodes = [];
    const ft = FC ? fcTeam.get(st.g + "|" + school) : null;
    if (ft && st.yr === String(CUR)) {
      const t = ft.t;
      nodes.push(table([
        { h: "#", cls: "num", cell: r => String(t.runners.indexOf(r) + 1) },
        { h: "Athlete", cell: r => r.aid ? linkA({ id: r.aid, n: r.n }) : r.n },
        { h: "Gr", cls: "ctr", cell: r => String(r.gr) },
        { h: "League final", cls: "num", cell: r => r.L ? fmtT(r.L) : "—" },
        { h: "Best adj. CS race", cls: "num", cell: r => r.SB ? fmtT(r.SB) : "—" },
        { h: "Projected", cls: "num", cell: r => el("b", null, fmtT(r.P)) },
      ], t.runners, "CCS forecast lineup — " + ft.rank + ordinal0(ft.rank) + " expected finish, win " + pct(t.p1) + ", top 3 " + pct(t.p3) +
        ", median score " + t.med + " (" + t.q10 + "–" + t.q90 + ")"));
      nodes.push(el("p", { class: "note" }, "Top five score; the next two displace. “Best adj. CS race” is the runner’s best other Crystal Springs race scaled to league-final conditions. " +
        "Adjusted times are projections, not performances."));
    }
    const dep = aths.map(a => bestXC(a, CS_KEY, yr)).filter(Boolean).sort((x, y) => x.secs - y.secs).slice(0, 10);
    dep.forEach((r, i) => r._rk = i + 1);
    if (dep.length) nodes.push(table([
      { h: "#", cls: "num", cell: r => String(r._rk) },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
      { h: "Season", cls: "ctr", cell: r => String(r.year) },
      { h: "Best", cls: "num", cell: r => r.time },
      { h: "Meet", cell: r => linkM(r.m) },
    ], dep, "Crystal Springs depth — " + (yr || "career") + " (2.95 mi)"));

    /* per-meet results for the selected season */
    if (yr) {
      const byMeet = new Map();
      for (const a of aths) for (const r of a.xcRs) if (r.year === yr && r.lvl === "V") {
        const k = r.m.idx;
        (byMeet.get(k) || byMeet.set(k, []).get(k)).push(r);
      }
      const meetRows = [...byMeet.entries()].map(([mi, rs]) => {
        const m = D.meets[mi], top = rs.slice().sort((x, y) => x.secs - y.secs);
        return { m, n: rs.length, top5: top.length >= 5 && m.distance_miles ? top.slice(0, 5).reduce((s, r) => s + r.secs, 0) : null,
                 best: top[0] };
      }).sort((x, y) => x.m.ts - y.m.ts);
      if (meetRows.length) nodes.push(table([
        { h: "Date", cell: r => fmtDate(r.m.ts) },
        { h: "Meet", cell: r => linkM(r.m) },
        { h: "Course", cell: r => r.m.course_id ? courseLabel(r.m.course_id + "|" + r.m.distance_miles) : "—" },
        { h: "Varsity runners", cls: "num", cell: r => String(r.n) },
        { h: "Top 5 total", cls: "num", cell: r => r.top5 ? fmtT(r.top5) : "—" },
        { h: "Front runner", cell: r => [linkA(r.best.a), " ", r.best.time] },
      ], meetRows, "Varsity results by meet, " + yr + " (top-5 total uses the five fastest varsity times at the meet, even across heats)"));
    }
    const roster = aths.filter(a => yr == null || a.yrs.includes(yr)).sort((x, y) => x.n.localeCompare(y.n));
    nodes.push(table([
      { h: "Athlete", cell: a => linkA(a) },
      { h: "Class", cls: "ctr", cell: a => classOf(a) || "—" },
      { h: "Seasons", cls: "ctr", cell: a => a.yrs.map(y => String(y).slice(2)).join(", ") },
      { h: "Races", cls: "num", cell: a => String(a.xcRs.filter(r => yr == null || r.year === yr).length) },
      { h: "CS best", cls: "num", cell: a => { const b = bestXC(a, CS_KEY, yr); return b ? b.time : "—"; } },
    ], roster, "Roster — " + roster.length + " athletes"));
    body.textContent = "";
    for (const n of nodes) body.appendChild(n);
  }
  setPage(school,
    el("div", { class: "crumbs" }, el("a", { href: "#/teams" }, "Teams"), " › "),
    el("h2", null, school),
    el("div", { class: "controls" },
      seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; pageTeam(slugName); }),
      el("label", null, "Season "), yearSel(st.yr, v => { st.yr = v; render(); }),
      el("a", { href: "#/vmeet" }, "Score this team against others →")),
    body);
  render();
}

/* ----- meets ----- */
const wxText = m => m.weather ? m.weather.tempF + "°F · " + m.weather.desc + (m.weather.precipMm > 0.5 ? " · rain" : "") : "—";
function pageMeets() {
  const st = pageState.meets = pageState.meets || { yr: String(CUR) };
  const holder = el("div");
  function render() {
    const list = D.meets.filter(m => m.year === +st.yr);
    const n = m => D.xc.filter(r => r.m === m).length;
    holder.textContent = "";
    holder.appendChild(table([
      { h: "Date", cell: m => fmtDateY(m.ts) },
      { h: "Meet", cell: m => linkM(m) },
      { h: "Type", cell: m => m.type },
      { h: "Course", cell: m => m.course_id ? el("a", { href: "#/course/" + m.course_id }, D.courses.get(m.course_id).name) : "—" },
      { h: "Dist", cls: "num", cell: m => m.distance_miles ? m.distance_miles + " mi" : "—" },
      { h: "D2 results", cls: "num", cell: m => String(n(m)) },
      { h: "Race-day weather", cell: m => wxText(m) },
    ], list));
  }
  setPage("Meets", el("h2", null, "Meets"),
    el("div", { class: "controls" }, el("label", null, "Season "), select(YEARS.map(y => [y, String(y)]), st.yr, v => { st.yr = v; render(); })),
    holder);
  render();
}

function pageMeet(id) {
  const m = meetById.get(id);
  if (!m) return setPage("Not found", el("h2", null, "Meet not found"));
  const nodes = [];
  if (m.course_id) {
    const c = D.courses.get(m.course_id);
    nodes.push();
    if (m.course_notes) nodes.push(el("p", { class: "note" }, m.course_notes));
  }
  const groups = new Map();
  for (const r of D.xc.filter(r => r.m === m)) {
    const k = genderName(r.a.g) + " · " + r.div;
    (groups.get(k) || groups.set(k, []).get(k)).push(r);
  }
  const order = [...groups.keys()].sort((x, y) => (x.startsWith("Boys") ? 0 : 1) - (y.startsWith("Boys") ? 0 : 1) ||
    (/Varsity/.test(x) ? 0 : 1) - (/Varsity/.test(y) ? 0 : 1) || x.localeCompare(y));
  for (const k of order) {
    const rs = groups.get(k).sort((x, y) => (x.place || 999) - (y.place || 999));
    nodes.push(table([
      { h: "Pl", cls: "num", cell: r => r.place ? String(r.place) : "—" },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
      { h: "Team", cell: r => linkS(r.a.s) },
      { h: "Time", cls: "num", cell: r => [el("b", null, r.time), tags(r.flags)] },
    ], rs, k + " — " + rs.length + " Division II finishers"));
  }
  setPage(m.name + " " + m.year,
    el("div", { class: "crumbs" }, el("a", { href: "#/meets" }, "Meets"), " › "),
    el("h2", null, m.name + (m.year !== CUR ? " " + m.year : "")),
    nodes);
}

/* ----- courses ----- */
function pageCourses() {
  const list = [...D.courses.values()].map(c => {
    const meets = D.meets.filter(m => m.course_id === c.course_id);
    return { c, meets, n: D.xc.filter(r => r.course === c).length };
  }).filter(x => x.meets.length).sort((x, y) => y.n - x.n);
  setPage("Courses", el("h2", null, "Courses"),
    table([
      { h: "Course", cell: r => el("a", { href: "#/course/" + r.c.course_id }, r.c.name) },
      { h: "Location", cell: r => r.c.city || "" },
      { h: "Character", cell: r => r.c.terrain || "" },
      { h: "Reputation", cls: "ctr", cell: r => r.c.speed || "" },
      { h: "Meets", cls: "num", cell: r => String(r.meets.length) },
      { h: "Results", cls: "num", cell: r => String(r.n) },
    ], list));
}

function pageCourse(cid) {
  const c = D.courses.get(cid);
  if (!c) return setPage("Not found", el("h2", null, "Course not found"));
  const st = pageState.course = pageState.course || { yr: String(CUR) };
  const meets = D.meets.filter(m => m.course_id === cid).sort((x, y) => y.ts - x.ts);
  const meetsT = table([
    { h: "Date", cell: m => fmtDateY(m.ts) },
    { h: "Meet", cell: m => linkM(m) },
    { h: "Dist", cls: "num", cell: m => (m.distance_miles || "?") + " mi" },
    { h: "Weather", cell: m => wxText(m) },
  ], meets, "Meets on this course");
  const boards = el("div");
  function renderBoards() {
    boards.textContent = "";
    const dists = [...new Set(meets.map(m => m.distance_miles).filter(Boolean))];
    const yr = st.yr === "all" ? null : +st.yr;
    const cols = [];
    for (const d of dists) {
      const ck = cid + "|" + d;
      if (!courseKeys.has(ck)) continue;
      for (const g of ["M", "F"]) {
        const rows = courseBoard(ck, g, { yr }).slice(0, 25);
        if (!rows.length) continue;
        rows.forEach((r, i) => r._rk = i + 1);
        cols.push(el("div", null, table([
          { h: "#", cls: "num", cell: r => String(r._rk) },
          { h: "Athlete", cell: r => linkA(r.a) },
          { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
          { h: "Team", cell: r => linkS(r.a.s) },
          { h: "Time", cls: "num", cell: r => [el("b", null, r.time), tags(r.flags, ["PR"])] },
          { h: "Meet", cell: r => linkM(r.m) },
        ], rows, genderName(g) + " — fastest 25 at " + d + " mi (" + (yr || "all seasons") + ")")));
      }
    }
    boards.appendChild(el("div", { class: "cols" }, cols));
  }
  const topoImg = el("img", { class: "topomap", src: "topo/" + cid + ".png", loading: "lazy",
    alt: "Topographic map of the terrain around " + c.name,
    onerror: e => { e.target.closest(".chartcard").style.display = "none"; } });
  const topoCard = el("div", { class: "chartcard" },
    el("div", { class: "chead" }, el("span", null, "Terrain — topographic map"),
      el("span", { class: "csub" }, "USGS 10 m elevation · ★ marks the researched venue point")), topoImg);
  setPage(c.name,
    el("div", { class: "crumbs" }, el("a", { href: "#/courses" }, "Courses"), " › "),
    el("h2", null, c.name),
    c.notes ? el("p", { class: "note" }, c.notes) : null,
    topoCard, meetsT,
    el("div", { class: "controls" }, el("label", null, "Boards for "), yearSel(st.yr, v => { st.yr = v; renderBoards(); }, "All seasons")),
    boards);
  renderBoards();
}

/* ----- compare ----- */
function pageCompare(idsStr) {
  const ids = (idsStr || "").split("+").filter(Boolean);
  const sel = ids.map(i => D.athletes.get(i)).filter(Boolean).slice(0, 4);
  const pickerHolder = el("div", { class: "controls" });
  const nav = list => { location.hash = "#/compare/" + list.map(a => a.id).join("+"); };
  function renderPicker() {
    pickerHolder.textContent = "";
    for (const a of sel) {
      pickerHolder.appendChild(el("span", { class: "pill" }, a.n + " (" + a.s + ") ",
        el("a", { href: "#", onclick: e => { e.preventDefault(); nav(sel.filter(x => x !== a)); } }, "✕")));
    }
    if (sel.length < 4) {
      const inp = el("input", { type: "text", placeholder: "add athlete…" });
      const drop = el("div", { class: "drop", style: "position:absolute;z-index:60;display:none" });
      const box = el("span", { class: "searchbox", style: "position:relative" }, inp, drop);
      inp.addEventListener("input", () => {
        const q = inp.value.trim().toLowerCase();
        drop.textContent = ""; drop.style.display = q ? "block" : "none";
        if (!q) return;
        const hits = [...D.athletes.values()].filter(a => a.n.toLowerCase().includes(q) && !sel.includes(a)).slice(0, 8);
        for (const a of hits) drop.appendChild(el("a", { href: "#", onclick: e => { e.preventDefault(); nav([...sel, a]); } },
          el("span", null, a.n), el("span", { class: "k" }, a.s)));
      });
      pickerHolder.appendChild(box);
    }
  }
  renderPicker();
  const nodes = [];
  if (sel.length >= 2) {
    for (const yr of YEARS) for (const ck of courseKeys.keys()) {
      const series = sel.map((a, i) => ({ name: a.n, color: SERIES[i], dash: DASH[i],
        points: a.xcRs.filter(r => r.courseKey === ck && r.year === yr).map(r => ({ x: r.m.ts, y: r.secs, label: a.n + " — " + r.m.name, tags: r.flags })) }))
        .filter(s => s.points.length);
      if (series.length >= 2 && series.some(s => s.points.length >= 2)) {
        const { card, body } = chartCard(courseLabel(ck) + " — " + yr, "same course — comparable");
        VIZ.lineChart(body, series);
        nodes.push(card);
      }
    }
    const common = [], seen = new Set();
    for (const a of sel) for (const r of a.xcRs) {
      const rk = raceKey(r);
      if (seen.has(rk)) continue;
      const inRace = (D.races.get(rk) || []).filter(o => sel.includes(o.a));
      if (inRace.length >= 2) { seen.add(rk); common.push({ rows: inRace, m: r.m, label: r.div }); }
    }
    common.sort((x, y) => y.m.ts - x.m.ts);
    if (common.length) nodes.push(table([
      { h: "Date", cell: c => fmtDateY(c.m.ts) },
      { h: "Meet", cell: c => linkM(c.m) },
      { h: "Race", cell: c => c.label },
      ...sel.map(a => ({ h: a.n, cls: "num", cell: c => {
        const r = c.rows.find(o => o.a === a);
        if (!r) return "—";
        const win = c.rows.every(o => o === r || r.secs <= o.secs);
        return [win ? el("b", null, r.time) : r.time, tags(r.flags, ["PR"])];
      } })),
    ], common, "Common races — fastest of the group in bold"));
  }
  setPage("Compare", el("h2", null, "Compare athletes"),
    pickerHolder, nodes.length ? nodes : el("p", { class: "note" }, sel.length >= 2 ? "No overlapping races yet." : "Add at least two athletes."));
}

/* ----- virtual meet ----- */
function pageVMeet() {
  const st = pageState.vmeet = pageState.vmeet || { g: "M", ck: CS_KEY, yr: String(CUR), schools: ["Sequoia", "Gunn", "Palo Alto"] };
  const body = el("div");
  function render() {
    body.textContent = "";
    const yr = st.yr === "all" ? null : +st.yr;
    const entries = st.schools.map(s => ({
      s, runners: [...D.athletes.values()].filter(a => a.s === s && a.g === st.g)
        .map(a => bestXC(a, st.ck, yr)).filter(Boolean).sort((x, y) => x.secs - y.secs).slice(0, 7) }));
    const short = entries.filter(e => e.runners.length < 5);
    const field = entries.flatMap(e => e.runners.map(r => ({ ...r, school: e.s }))).sort((x, y) => x.secs - y.secs);
    field.forEach((r, i) => r.vplace = i + 1);
    const scores = entries.filter(e => e.runners.length >= 5).map(e => {
      const places = field.filter(f => f.school === e.s).map(f => f.vplace);
      return { s: e.s, score: places.slice(0, 5).reduce((x, y) => x + y, 0), sixth: places[5] || 999, places };
    }).sort((x, y) => x.score - y.score || x.sixth - y.sixth);
    if (short.length) body.appendChild(el("div", { class: "banner gray" },
      "Not enough scorers (need 5 with a mark on this course): " + short.map(e => e.s).join(", ")));
    if (scores.length >= 2) body.appendChild(table([
      { h: "Pl", cls: "num", cell: r => String(scores.indexOf(r) + 1) },
      { h: "Team", cell: r => linkS(r.s) },
      { h: "Score", cls: "num", cell: r => el("b", null, String(r.score)) },
      { h: "Scoring places", cell: r => r.places.slice(0, 7).join(", ") },
    ], scores, "Virtual meet — " + courseLabel(st.ck) + ", " + genderName(st.g).toLowerCase() + " (5 score, 2 displace)"));
    body.appendChild(table([
      { h: "Pl", cls: "num", cell: r => String(r.vplace) },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
      { h: "Team", cell: r => linkS(r.school) },
      { h: "Seed (course best)", cls: "num", cell: r => [el("b", null, r.time), " ", el("span", { class: "note" }, "@ " + r.m.name + " " + r.m.year)] },
    ], field, "Combined field, seeded by same-course best"));
  }
  function page() {
    const cks = [...courseKeys.entries()].sort((x, y) => y[1].n - x[1].n);
    const pickers = el("span", null);
    for (let i = 0; i < Math.min(st.schools.length + 1, 8); i++) {
      pickers.appendChild(select([["", i < 2 ? "— pick —" : "— add —"], ...D.schools.map(s => [s, s])], st.schools[i] || "", v => {
        if (v) st.schools[i] = v; else st.schools.splice(i, 1);
        st.schools = [...new Set(st.schools)]; page();
      }));
      pickers.appendChild(document.createTextNode(" "));
    }
    setPage("Virtual meet", el("h2", null, "Virtual meet"),
      el("div", { class: "controls" },
        seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; page(); }),
        el("label", null, "Course "), select(cks.map(([ck]) => [ck, courseLabel(ck)]), st.ck, v => { st.ck = v; render(); }),
        el("label", null, "Bests from "), yearSel(st.yr, v => { st.yr = v; render(); }, "career"),
        pickers),
      body);
    render();
  }
  page();
}

/* ----- trends ----- */
function pageTrends() {
  const st = pageState.trends = pageState.trends || { g: "M" };
  const body = el("div");
  function render() {
    body.textContent = "";
    const imps = improvements(st.g, CUR).slice(0, 20);
    imps.forEach((r, i) => r._rk = i + 1);
    body.appendChild(table([
      { h: "#", cls: "num", cell: r => String(r._rk) },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Team", cell: r => linkS(r.a.s) },
      { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
      { h: "Course", cell: r => courseLabel(r.ck) },
      { h: "First → Best", cls: "num", cell: r => r.first.time + " → " + r.best.time },
      { h: "Drop", cls: "num", cell: r => "−" + r.drop.toFixed(1) + "s (" + r.pct.toFixed(1) + "%)" },
    ], imps, CUR + " in-season movement — first race vs best later race, same course (min 2 races; off-days and 80°F+ meets excluded, since those heat days make early times look worse than they were)"));

    const prev = CUR - 1;
    const y = yoy(st.g, CS_KEY, prev, CUR);
    const top = y.slice(0, 20);
    top.forEach((r, i) => r._rk = i + 1);
    body.appendChild(table([
      { h: "#", cls: "num", cell: r => String(r._rk) },
      { h: "Athlete", cell: r => linkA(r.a) },
      { h: "Team", cell: r => linkS(r.a.s) },
      { h: "Class", cls: "ctr", cell: r => classOf(r.a) || "—" },
      { h: prev + " → " + CUR, cls: "num", cell: r => r.b0.time + " → " + r.b1.time },
      { h: "Change", cls: "num", cell: r => (r.d >= 0 ? "−" : "+") + Math.abs(r.d).toFixed(1) + "s (" + r.pct.toFixed(1) + "%)" },
    ], top, "Biggest year-over-year drops at Crystal Springs, " + prev + " → " + CUR + " (" + y.length + " returning runners with both marks)"));
    if (y.length >= 10) {
      const pts = y.map(r => ({ x: r.b0.secs, y: r.b1.secs, label: r.a.n + " (" + r.a.s + ")",
        sub: prev + " " + r.b0.time + " · " + CUR + " " + r.b1.time, color: SERIES[0] }));
      const { card, body: cb } = chartCard("Returning runners at Crystal Springs", "each dot is one athlete; below the diagonal = faster than last year");
      VIZ.scatter(cb, pts, { xLabel: prev + " best (Crystal Springs 2.95 mi)", yLabel: CUR + " best", diagonal: true });
      body.appendChild(card);
    }
    const cohort = [];
    for (const yr of YEARS) {
      const bests = [...D.athletes.values()].filter(a => a.g === st.g).map(a => bestXC(a, CS_KEY, yr)).filter(Boolean)
        .filter(r => r.lvl === "V").map(r => r.secs).sort((p, q) => p - q);
      if (bests.length < 10) continue;
      cohort.push({ yr, n: bests.length, top: bests[0], p10: bests[Math.floor(bests.length * 0.1)],
        med: bests[Math.floor(bests.length / 2)] });
    }
    body.appendChild(table([
      { h: "Season", cls: "ctr", cell: r => String(r.yr) },
      { h: "D2 varsity runners", cls: "num", cell: r => String(r.n) },
      { h: "Fastest", cls: "num", cell: r => fmtT(r.top) },
      { h: "90th pctile", cls: "num", cell: r => fmtT(r.p10) },
      { h: "Median", cls: "num", cell: r => fmtT(r.med) },
    ], cohort, "Division II varsity runners’ Crystal Springs bests by season (held-data runners only; conditions differ by year)"));
  }
  setPage("Trends", el("h2", null, "Trends & analytics"),
    el("div", { class: "controls" }, seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; render(); })),
    body);
  render();
}

/* ----- rivalry web ----- */
const SCHOOL_COLOR = new Map(D.schools.map((s, i) =>
  [s, "hsl(" + Math.round(i * 137.508 % 360) + ", 32%, 42%)"]));
const shortName = n => {
  const parts = n.split(" ");
  return parts.length > 1 ? parts[0][0] + ". " + parts.slice(1).join(" ") : n;
};
const webTip = el("div", { class: "viztip", style: "display:none" });
document.body.appendChild(webTip);

/* head-to-head pair stats: every pair of cross-school athletes who finished
   the same race, with wins each way and margins relative to the winner */
const pairCache = new Map();
function buildPairs(g, season) {
  const ckey = g + "|" + season;
  if (pairCache.has(ckey)) return pairCache.get(ckey);
  const pairs = new Map();
  for (const [rk, rows] of D.races) {
    if (season !== "all" && String(D.meets[+rk.split("|")[1]].year) !== season) continue;
    const rs = rows.filter(r => r.a.g === g);
    for (let i = 0; i < rs.length; i++) {
      for (let j = i + 1; j < rs.length; j++) {
        const A = rs[i], B = rs[j];
        if (A.a === B.a || A.a.s === B.a.s) continue;
        const [p, q] = A.a.id < B.a.id ? [A, B] : [B, A];
        const key = p.a.id + "|" + q.a.id;
        let e = pairs.get(key);
        if (!e) { e = { a: p.a, b: q.a, n: 0, wa: 0, wb: 0, margins: [] }; pairs.set(key, e); }
        e.n++;
        if (p.secs < q.secs) e.wa++; else if (q.secs < p.secs) e.wb++;
        e.margins.push(Math.abs(p.secs - q.secs) / Math.min(p.secs, q.secs));
      }
    }
  }
  for (const e of pairs.values()) {
    e.margins.sort((x, y) => x - y);
    e.med = e.margins[Math.floor(e.margins.length / 2)];
  }
  pairCache.set(ckey, pairs);
  return pairs;
}

function pageWeb() {
  const st = pageState.web = pageState.web || { g: "M", season: String(CUR), minN: 3, close: true, school: "" };
  const holder = el("div");
  const countEl = el("span", { class: "note" });

  function render() {
    holder.textContent = "";
    webTip.style.display = "none";
    const pairs = buildPairs(st.g, st.season);
    let edges = [...pairs.values()].filter(e =>
      e.n >= st.minN && (!st.close || e.med <= 0.035));
    if (st.school) edges = edges.filter(e => e.a.s === st.school || e.b.s === st.school);

    const nodeMap = new Map();
    for (const e of edges) {
      for (const ath of [e.a, e.b]) {
        if (!nodeMap.has(ath.id)) nodeMap.set(ath.id, { a: ath, sum: 0, edges: [] });
        const nd = nodeMap.get(ath.id);
        nd.sum += e.n; nd.edges.push(e);
      }
      e.na = nodeMap.get(e.a.id); e.nb = nodeMap.get(e.b.id);
    }
    const nodes = [...nodeMap.values()];
    countEl.textContent = nodes.length + " athletes · " + edges.length + " rivalry links";
    if (!nodes.length) {
      holder.appendChild(el("p", { class: "note" },
        "No rivalries match these filters — lower the minimum meetings or allow non-close finishes."));
      return;
    }

    const W = 1000, H = 640;
    const vb = { x: 0, y: 0, w: W, h: H };
    const NSVG = "http://www.w3.org/2000/svg";
    const sEl = (tag, attrs) => {
      const n = document.createElementNS(NSVG, tag);
      for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
      return n;
    };
    const svg = sEl("svg", { viewBox: "0 0 " + W + " " + H });
    const edgeG = sEl("g"), nodeG = sEl("g");
    svg.appendChild(edgeG); svg.appendChild(nodeG);

    for (const e of edges) {
      e.baseOp = Math.max(0.14, Math.min(0.7, 0.75 - e.med * 14));
      e.line = sEl("line", { stroke: "#8f8d83", "stroke-opacity": e.baseOp,
                             "stroke-width": Math.min(4, 0.5 + e.n * 0.3) });
      edgeG.appendChild(e.line);
    }
    for (const nd of nodes) {
      /* start clustered by school so the layout settles into recognizable groups */
      const ang = Math.max(0, D.schools.indexOf(nd.a.s)) / D.schools.length * 2 * Math.PI;
      nd.x = W / 2 + Math.cos(ang) * 230 + (Math.random() - 0.5) * 90;
      nd.y = H / 2 + Math.sin(ang) * 150 + (Math.random() - 0.5) * 90;
      nd.vx = 0; nd.vy = 0;
      nd.r = 4 + Math.sqrt(nd.sum) * 1.1;
      nd.c = sEl("circle", { r: nd.r, fill: SCHOOL_COLOR.get(nd.a.s),
                             stroke: "#ffffff", "stroke-width": 1.5 });
      nd.t = sEl("text", { "text-anchor": "middle", "font-size": 8.5, fill: "#52514e",
                           "font-family": "system-ui,sans-serif", "pointer-events": "none" });
      nd.t.textContent = shortName(nd.a.n);
      nd.g = sEl("g");
      nd.g.appendChild(nd.c); nd.g.appendChild(nd.t);
      nodeG.appendChild(nd.g);
      nd.c.__nd = nd;
    }

    let focused = null, dragNode = null, pan = null, needsDraw = true, alpha = 1;
    let userView = false, labelOp = 1, pinned = null;   // auto-fit the view until the user pans/zooms
    function setFocus(nd) {
      focused = nd;
      if (!nd) {
        for (const o of nodes) o.g.setAttribute("opacity", 1);
        for (const e of edges) e.line.setAttribute("stroke-opacity", e.baseOp);
        webTip.style.display = "none";
        return;
      }
      const nbr = new Set([nd]);
      for (const e of nd.edges) { nbr.add(e.na); nbr.add(e.nb); }
      for (const o of nodes) o.g.setAttribute("opacity", nbr.has(o) ? 1 : 0.12);
      for (const e of edges) e.line.setAttribute("stroke-opacity", nd.edges.includes(e) ? 0.85 : 0.04);
    }
    function clearFocus() { setFocus(pinned); }
    function pin(nd, zoom = true) {
      if (pinned) { pinned.c.setAttribute("stroke", "#ffffff"); pinned.c.setAttribute("stroke-width", 1.5); pinned.t.setAttribute("font-weight", "normal"); }
      pinned = nd;
      if (nd) {
        nd.c.setAttribute("stroke", "#000000"); nd.c.setAttribute("stroke-width", 3);
        nd.t.setAttribute("font-weight", "bold"); nd.t.setAttribute("opacity", 1);
        nodeG.appendChild(nd.g);                       // draw on top
        if (zoom) {
          const R = svg.getBoundingClientRect();
          const asp = R.width > 0 && R.height > 0 ? R.width / R.height : W / H;
          vb.w = 650; vb.h = vb.w / asp; vb.x = nd.x - vb.w / 2; vb.y = nd.y - vb.h / 2;
          userView = true; needsDraw = true;
        }
      }
      setFocus(pinned);
    }
    function showNodeTip(nd, ev) {
      webTip.textContent = "";
      webTip.appendChild(el("div", null, el("b", null, nd.a.n)));
      webTip.appendChild(el("div", { class: "tt-x" }, nd.a.s + (nd.a.gr ? " · Grade " + nd.a.gr : "")));
      for (const e of nd.edges.slice().sort((x, y) => y.n - x.n).slice(0, 6)) {
        const me = e.na === nd, opp = me ? e.b : e.a;
        webTip.appendChild(el("div", { class: "row" },
          el("b", null, (me ? e.wa : e.wb) + "–" + (me ? e.wb : e.wa)),
          el("span", { class: "lbl" }, "vs " + opp.n + " (" + opp.s + ", " + e.n + " races)")));
      }
      webTip.appendChild(el("div", { class: "tt-x" }, "double-click to open athlete page"));
      webTip.style.display = "block";
      const r = webTip.getBoundingClientRect();
      let x = ev.clientX + 14, y = ev.clientY + 12;
      if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
      if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 12;
      webTip.style.left = x + "px"; webTip.style.top = y + "px";
    }

    function step() {
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = a.x - b.x, dy = a.y - b.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 1; }
          if (d2 > 180 * 180) continue;
          const f = 1400 * alpha / d2;
          a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
        }
      }
      for (const e of edges) {
        const dx = e.nb.x - e.na.x, dy = e.nb.y - e.na.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const rest = 60 + e.na.r + e.nb.r;
        const f = (d - rest) * 0.03 * Math.min(1, e.n / 6) * alpha / d;
        e.na.vx += dx * f; e.na.vy += dy * f;
        e.nb.vx -= dx * f; e.nb.vy -= dy * f;
      }
      for (const nd of nodes) {
        if (nd === dragNode) { nd.vx = 0; nd.vy = 0; continue; }
        nd.vx += (W / 2 - nd.x) * 0.004 * alpha;
        nd.vy += (H / 2 - nd.y) * 0.004 * alpha;
        nd.vx *= 0.55; nd.vy *= 0.55;
        nd.x += Math.max(-14, Math.min(14, nd.vx));
        nd.y += Math.max(-14, Math.min(14, nd.vy));
      }
      alpha *= 0.985;
    }
    function draw() {
      if (!userView) {
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        for (const nd of nodes) {
          x0 = Math.min(x0, nd.x - nd.r); x1 = Math.max(x1, nd.x + nd.r);
          y0 = Math.min(y0, nd.y - nd.r); y1 = Math.max(y1, nd.y + nd.r);
        }
        const pad = 40, bw = x1 - x0 + 2 * pad, bh = y1 - y0 + 2 * pad;
        const R = svg.getBoundingClientRect();
        const asp = R.width > 0 && R.height > 0 ? R.width / R.height : W / H;
        const w = Math.max(bw, bh * asp), h = w / asp;       // match on-screen aspect
        const tx = x0 - pad - (w - bw) / 2, ty = y0 - pad - (h - bh) / 2;
        vb.x += (tx - vb.x) * 0.1; vb.y += (ty - vb.y) * 0.1;
        vb.w += (w - vb.w) * 0.1; vb.h += (h - vb.h) * 0.1;
      }
      const op = Math.max(0, Math.min(1, (1900 - vb.w) / 600));
      if (Math.abs(op - labelOp) > 0.04) {
        labelOp = op;
        for (const nd of nodes) if (nd !== pinned) nd.t.setAttribute("opacity", op.toFixed(2));
      }
      svg.setAttribute("viewBox", vb.x + " " + vb.y + " " + vb.w + " " + vb.h);
      for (const nd of nodes) {
        nd.c.setAttribute("cx", nd.x); nd.c.setAttribute("cy", nd.y);
        nd.t.setAttribute("x", nd.x); nd.t.setAttribute("y", nd.y + nd.r + 9);
      }
      for (const e of edges) {
        e.line.setAttribute("x1", e.na.x); e.line.setAttribute("y1", e.na.y);
        e.line.setAttribute("x2", e.nb.x); e.line.setAttribute("y2", e.nb.y);
      }
    }
    function frame() {
      if (!svg.isConnected) { webTip.style.display = "none"; return; }
      if (alpha > 0.012 || dragNode) { step(); step(); draw(); }
      else if (needsDraw || !userView) { draw(); needsDraw = false; }
      requestAnimationFrame(frame);
    }

    function toWorld(ev) {
      const pt = svg.createSVGPoint();
      pt.x = ev.clientX; pt.y = ev.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      return { x: p.x, y: p.y };
    }
    const ptrs = new Map();
    let pinchD = 0, tap = null;
    const pdist = () => { const [p, q] = [...ptrs.values()]; return Math.hypot(p.x - q.x, p.y - q.y) || 1; };
    function zoomAt(cx, cy, k) {
      const p = toWorld({ clientX: cx, clientY: cy });
      k = Math.max(200 / vb.w, Math.min(4000 / vb.w, k));
      vb.x = p.x - (p.x - vb.x) * k; vb.y = p.y - (p.y - vb.y) * k;
      vb.w *= k; vb.h *= k;
      userView = true; needsDraw = true;
    }
    svg.addEventListener("pointerdown", ev => {
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size === 2) {                    // two fingers: pinch-zoom
        dragNode = null; pan = null; tap = null; pinchD = pdist();
      } else {
        const nd = ev.target.__nd;
        tap = { x: ev.clientX, y: ev.clientY, nd };
        if (nd) { dragNode = nd; webTip.style.display = "none"; alpha = Math.max(alpha, 0.25); }
        else pan = toWorld(ev);   // world-space anchor to keep under the cursor
      }
      svg.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    svg.addEventListener("pointermove", ev => {
      if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size === 2) {
        const d = pdist(), [p, q] = [...ptrs.values()];
        zoomAt((p.x + q.x) / 2, (p.y + q.y) / 2, pinchD / d);
        pinchD = d;
        return;
      }
      if (tap && Math.hypot(ev.clientX - tap.x, ev.clientY - tap.y) > 8) tap = null;
      if (dragNode) {
        const p = toWorld(ev);
        dragNode.x = p.x; dragNode.y = p.y;
        alpha = Math.max(alpha, 0.2);
      } else if (pan) {
        const p = toWorld(ev);
        vb.x += pan.x - p.x; vb.y += pan.y - p.y;
        userView = true; needsDraw = true;
      } else {
        const nd = ev.target.__nd;
        if (nd) { if (focused !== nd) setFocus(nd); showNodeTip(nd, ev); }
        else if (focused !== pinned) clearFocus();
      }
    });
    svg.addEventListener("pointerup", ev => {
      ptrs.delete(ev.pointerId);
      if (ev.pointerType !== "mouse" && tap && ptrs.size === 0) {   // touch tap
        if (tap.nd) {
          if (pinned === tap.nd) location.hash = "#/athlete/" + tap.nd.a.id;   // second tap opens the athlete
          else { pin(tap.nd, false); showNodeTip(tap.nd, ev); webTip.appendChild(el("div", { class: "tt-x" }, "tap again to open")); }
        } else { pin(null); webTip.style.display = "none"; }
      }
      tap = null; dragNode = null; pan = null; pinchD = 0;
      if (svg.hasPointerCapture(ev.pointerId)) svg.releasePointerCapture(ev.pointerId);
    });
    svg.addEventListener("pointercancel", ev => { ptrs.delete(ev.pointerId); tap = null; dragNode = null; pan = null; });
    svg.addEventListener("pointerleave", () => { if (!dragNode && !pan) clearFocus(); });
    svg.addEventListener("dblclick", ev => {
      const nd = ev.target.__nd;
      if (nd) location.hash = "#/athlete/" + nd.a.id;
    });
    svg.addEventListener("wheel", ev => {
      ev.preventDefault();
      zoomAt(ev.clientX, ev.clientY, ev.deltaY > 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });

    const legend = el("div", { class: "weblegend" },
      [...new Set(nodes.map(nd => nd.a.s))].sort().map(s =>
        el("span", null, el("span", { class: "dot", style: "background:" + SCHOOL_COLOR.get(s) }), s)));
    holder.appendChild(el("div", { class: "webwrap" }, svg, legend));

    /* search: highlight one athlete in the graph */
    const msg = el("span", { class: "note" });
    const inp = el("input", { type: "text", placeholder: "find an athlete…" });
    const drop = el("div", { class: "drop", style: "position:absolute;left:0;bottom:30px;top:auto;z-index:60;display:none" });
    const clearBtn = el("a", { href: "#", onclick: e => { e.preventDefault(); inp.value = ""; msg.textContent = ""; userView = false; pin(null); } }, "clear");
    inp.addEventListener("input", () => {
      const q = inp.value.trim().toLowerCase();
      drop.textContent = ""; drop.style.display = q ? "block" : "none"; msg.textContent = "";
      if (!q) return;
      const inGraph = new Map(nodes.map(nd => [nd.a.id, nd]));
      const hits = [...D.athletes.values()].filter(a => a.g === st.g && a.n.toLowerCase().includes(q))
        .sort((x, y) => (inGraph.has(y.id) - inGraph.has(x.id)) || x.n.localeCompare(y.n)).slice(0, 8);
      for (const a of hits) {
        const nd = inGraph.get(a.id);
        drop.appendChild(el("a", { href: "#", onclick: e => {
          e.preventDefault(); drop.style.display = "none"; inp.value = a.n;
          if (nd) { msg.textContent = ""; pin(nd); }
          else msg.textContent = a.n + " has no links with these filters. Try fewer minimum meetings, another season, or turn off close finishes only.";
        } }, el("span", null, a.n), el("span", { class: "k" }, a.s + (nd ? "" : " · not shown"))));
      }
    });
    holder.appendChild(el("div", { class: "controls" },
      el("span", { class: "searchbox", style: "position:relative" }, inp, drop), clearBtn, msg));
    requestAnimationFrame(frame);
  }

  function page() {
    setPage("Rivalry web",
      el("h2", null, "Rivalry web"),
      el("div", { class: "controls" },
        seg([{ v: "M", label: "Boys" }, { v: "F", label: "Girls" }], st.g, v => { st.g = v; page(); }),
        el("label", null, "Season "), yearSel(st.season, v => { st.season = v; page(); }),
        el("label", null, "Min meetings "),
        el("select", { onchange: e => { st.minN = +e.target.value; render(); } },
          [2, 3, 4, 5, 6, 8].map(n => { const o = el("option", { value: n }, String(n)); if (st.minN === n) o.selected = true; return o; })),
        el("label", { class: "chk" },
          (() => { const c = el("input", { type: "checkbox", onchange: e => { st.close = e.target.checked; render(); } });
                   c.checked = st.close; return c; })(),
          "close finishes only (within ~3.5%)"),
        el("label", null, "Focus school "),
        el("select", { onchange: e => { st.school = e.target.value; render(); } },
          el("option", { value: "" }, "All"),
          D.schools.map(s => { const o = el("option", { value: s }, s); if (s === st.school) o.selected = true; return o; })),
        countEl),
      holder);
    render();
  }
  page();
}

/* ----- notes ----- */
function pageNotes() {
  const bt = FC && FC.backtest;
  const btRows = bt ? Object.entries(bt).map(([k, v]) => ({ k, v })) : [];
  setPage("Notes & methodology",
    el("h2", null, "Notes & methodology"),
    el("h3", null, "Where the data comes from"),
    el("p", null, "Results are parsed from the public meet-results pages published by the leagues and meet hosts (Lynbrook’s results archive, MeetPro pages for the PAL, BVAL, WCAL, Crystal Springs Invitational and CCS Championships, and Hy-Tek exports for SCVAL #1 and PAL #1). Only runners from the 21 Division II teams are kept; places shown are within the full race, but other teams’ finishers are not listed. The " + CUR + " season covers " + D.meets.filter(m => m.year === CUR).length +
      " meets. Earlier seasons (" + YEARS.filter(y => y !== CUR).sort().join(", ") + ") hold only Crystal Springs-course races: league finals, the Crystal Springs Invitational and, for 2024–25, the CCS Championships. Past results are kept for today’s Division II teams, so teams that were in a different division in an earlier year may be missing some of that year’s runners."),
    el("p", null, "Known gaps: the BVAL regular-season meets and WBAL/ADAL meets were not available, so a few teams (Branham, Leigh, Silver Creek, Christopher, Everett Alvarez, Rancho San Juan) have only their league final plus a handful of invitationals. PAL #1 comes from a two-column text export and may miss some rows. Athletes are matched by name plus team; two runners with the same name on the same team would be merged."),
    el("h3", null, "The same-course rule"),
    el("p", null, "Times are never compared across courses or distances. Rankings, PRs, season bests, virtual meets and charts group results by course plus distance, so Baylands at 3.1 mi is a different board from Baylands at 2.49 mi. The only cross-course comparison on the site is the CCS forecast, which scales other races to Crystal Springs using the runners who raced both days (see below). Where a meet’s distance is uncertain the meet page says so; the PAL #3 distance (Bedwell Bayfront Park) was not stated in the 2026 results and is assumed to be 3.1069 mi."),
    el("h3", null, "Tags"),
    el("p", null,
      el("span", { class: "tag PR" }, "PR"), " the athlete’s best mark of that season on that course and distance (off-day races are not eligible). ",
      el("span", { class: "tag OFF" }, "OFF"), " an off-day: the athlete ran more than about 5.5% slower than their own best on the same course within 35 days that season, and more than 4.5% slower than the typical athlete did at that meet. The model sees only the Division II runners it holds, so it does not try to infer team workouts or partial squads."),
    FC ? [
      el("h3", null, "The CCS forecast"),
      el("p", null, "Each runner’s form estimate is an even blend of their league-final time and their best other " + CUR + " Crystal Springs race, with the other race scaled to league-final conditions by the upper quartile of athletes who ran both days. Runners without a league final get a 2% allowance. The league-final-to-CCS improvement factor (boys " + FC.M.r0 + ", girls " + FC.F.r0 + ") is the 2024–25 median. Simulated noise is about 2.1% (boys) and 2.3% (girls) per runner plus a shared team term, drawn from a heavy-tailed t distribution; 20,000 simulated races, fixed seed. Lineup choices that a coach would know about (for example which Sequoia runners are racing) are set by hand in the model. The forecast is a snapshot made before the CCS Championships and is not updated by later results. Written reports: ",
        el("a", { href: "papers/ccs-d2-boys-forecast.pdf" }, "boys"), ", ",
        el("a", { href: "papers/ccs-d2-girls-forecast.pdf" }, "girls"), ", and the ",
        el("a", { href: "papers/scval-champs-time-audit.pdf" }, "SCVAL Championships time audit"), "."),
      el("p", null, "Backtest on the 2024 and 2025 Division II races: the table lists the actual top eight against the model’s top eight, the probability the model gave the real winner, how many of the real top ten were in its top ten, and the mean absolute team-place error."),
      table([
        { h: "Race", cell: r => r.k.slice(0, 4) + " " + (r.k.endsWith("B") ? "boys" : "girls") },
        { h: "Actual top 3", cell: r => r.v.actual.slice(0, 3).join(", ") },
        { h: "Forecast top 3", cell: r => r.v.pred.slice(0, 3).join(", ") },
        { h: "P(actual winner)", cls: "num", cell: r => pct(r.v.p_actual_winner) },
        { h: "Top-10 overlap", cls: "num", cell: r => String(r.v.top10_overlap) },
        { h: "Mean place error", cls: "num", cell: r => r.v.mae.toFixed(1) },
      ], btRows)] : null,
    el("h3", null, "Courses & weather"),
    el("p", null, "Venue attributions come from each meet’s own listing and the league schedules. Race-day weather is the 1–5 p.m. window at the venue from the Open-Meteo historical archive. Course pages include a topographic map rendered from USGS 10 m elevation data over a 4.2 km window centered on the venue coordinates, which are approximate (about 1 km), so the map shows the terrain around the venue rather than the exact course line. Courses without a map (the Gunn, Lynbrook and Polo Fields venues) were added without one."),
    el("h3", null, "Data generated"),
    el("p", null, RAW.generated + ". Built from the XCAnalysis project data; see its README for how to re-download the raw results."));
}

/* ---------------- search ---------------- */
const searchIdx = [];
for (const a of D.athletes.values()) searchIdx.push({ label: a.n, k: a.s + (a.yrs.includes(CUR) ? "" : " · " + a.yrs[a.yrs.length - 1]), href: "#/athlete/" + a.id, q: a.n.toLowerCase() });
for (const s of D.schools) searchIdx.push({ label: s, k: "team", href: "#/team/" + slugify(s), q: s.toLowerCase() });
for (const m of D.meets) searchIdx.push({ label: m.name + " " + m.year, k: fmtDate(m.ts), href: "#/meet/" + m.id, q: (m.name + " " + m.year).toLowerCase() });
function initSearch() {
  const inp = document.getElementById("q"), drop = document.getElementById("qdrop");
  let selIdx = -1, hits = [];
  function close() { drop.style.display = "none"; selIdx = -1; }
  function renderDrop() {
    drop.textContent = "";
    hits.forEach((h, i) => drop.appendChild(el("a", { href: h.href, class: i === selIdx ? "sel" : "", onclick: () => { close(); inp.value = ""; } },
      el("span", null, h.label), el("span", { class: "k" }, h.k))));
    drop.style.display = hits.length ? "block" : "none";
  }
  inp.addEventListener("input", () => {
    const q = inp.value.trim().toLowerCase();
    if (!q) return close();
    const starts = searchIdx.filter(x => x.q.startsWith(q));
    const contains = searchIdx.filter(x => !x.q.startsWith(q) && x.q.includes(q));
    hits = [...starts, ...contains].slice(0, 8); selIdx = -1;
    renderDrop();
  });
  inp.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { selIdx = Math.min(selIdx + 1, hits.length - 1); renderDrop(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { selIdx = Math.max(selIdx - 1, 0); renderDrop(); e.preventDefault(); }
    else if (e.key === "Enter" && hits.length) { location.hash = hits[Math.max(selIdx, 0)].href.slice(1); inp.value = ""; close(); }
    else if (e.key === "Escape") close();
  });
  document.addEventListener("click", e => { if (!e.target.closest(".searchbox")) close(); });
}

/* ---------------- router ---------------- */
const routes = [
  [/^\/?$/, pageHome],
  [/^\/forecast$/, pageForecast],
  [/^\/athletes$/, pageAthletes],
  [/^\/athlete\/(.+)$/, m => pageAthlete(m[1])],
  [/^\/teams$/, pageTeams],
  [/^\/team\/(.+)$/, m => pageTeam(m[1])],
  [/^\/meets$/, pageMeets],
  [/^\/meet\/(.+)$/, m => pageMeet(m[1])],
  [/^\/courses$/, pageCourses],
  [/^\/course\/(.+)$/, m => pageCourse(m[1])],
  [/^\/compare(?:\/(.*))?$/, m => pageCompare(m[1] || "")],
  [/^\/vmeet$/, pageVMeet],
  [/^\/web$/, pageWeb],
  [/^\/trends$/, pageTrends],
  [/^\/notes$/, pageNotes],
];
function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      fn(m);
      const sec = h.replace(/^\/(athlete|team|meet|course)\//, "/$1s/");
      for (const a of document.querySelectorAll("nav.main a")) {
        a.className = sec.startsWith(a.getAttribute("href").slice(1)) && a.getAttribute("href") !== "#/" ? "on"
          : (a.getAttribute("href") === "#/" && h === "/" ? "on" : "");
      }
      return;
    }
  }
  setPage("Not found", el("h2", null, "Page not found"), el("p", null, el("a", { href: "#/" }, "← home")));
}
window.addEventListener("hashchange", route);
initSearch();
route();
})();
