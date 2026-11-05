// Moonshot engine: prompts, name matching, rarity scoring. No DOM.
(function (root) {
  const TIERS = [
    { name: 'Bunt', pts: 10, air: 4 },
    { name: 'Single', pts: 20, air: 6 },
    { name: 'Double', pts: 35, air: 8 },
    { name: 'Triple', pts: 50, air: 10 },
    { name: 'Home Run', pts: 75, air: 13 },
    { name: 'Grand Slam', pts: 100, air: 16 },
  ];
  // Share of the prompt's fame that has to sit above an answer to reach each tier.
  const CUTS = [0.12, 0.32, 0.52, 0.72, 0.9];
  // ...and how many fits have to be more famous: the 2nd-best answer is never a Triple.
  const RANKS = [2, 5, 10, 20, 40];
  const WEIGHT = 0.75;   // fame is stored squared; this softens it so one superstar can't own a pool

  const key = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
  const typed = raw => raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[.'’`-]/g, '').split(/[^a-z]+/).filter(t => t && !SUFFIX.has(t));

  function rng(seed) {
    let h = 1779033703 ^ seed.length;
    for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
  function shuffle(r, arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // Optimal string alignment distance, bailing out once it exceeds max.
  function dist(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      let rowMin = Infinity;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        rowMin = Math.min(rowMin, d[i][j]);
      }
      if (rowMin > max) return max + 1;
    }
    return d[a.length][b.length];
  }

  function build(data) {
    const players = data.players.map(([first, last, given, fame, years, teams, line], i) => {
      const fulls = new Set([key(first + last)]);
      if (given) fulls.add(key(given + last));
      return { i, name: `${first} ${last}`.trim(), last, fame, years, teams, line, fulls: [...fulls], lastKey: key(last) };
    });
    const nick = new Map(Object.entries(data.nicknames || {}));
    const byFull = new Map(), byLast = new Map();
    for (const p of players) {
      for (const k of p.fulls) { if (!byFull.has(k)) byFull.set(k, []); byFull.get(k).push(p); }
      if (!byLast.has(p.lastKey)) byLast.set(p.lastKey, []); byLast.get(p.lastKey).push(p);
    }
    const famous = list => list.reduce((a, b) => (b.fame > a.fame ? b : a));

    const prompts = data.prompts.map(([id, fam, text, deltas]) => {
      let n = 0;
      const ids = deltas.map(d => (n += d));
      let cache = null;
      // pool sorted by fame, with the running share of fame above each player
      const ranked = () => {
        if (cache) return cache;
        const list = ids.map(i => players[i]).sort((a, b) => b.fame - a.fame);
        const w = p => Math.pow(p.fame, WEIGHT);
        const total = list.reduce((s, p) => s + w(p), 0);
        const above = new Map(), rank = new Map();
        let run = 0, k = 0;
        while (k < list.length) {
          let j = k, tie = 0;
          while (j < list.length && list[j].fame === list[k].fame) tie += w(list[j++]);
          for (let m = k; m < j; m++) { above.set(list[m].i, run / total); rank.set(list[m].i, k); }
          run += tie; k = j;
        }
        return (cache = { list, above, rank });
      };
      return { id, family: fam, text, ids, set: new Set(ids), size: ids.length, ranked };
    });

    function tierOf(pr, p) {
      const { above, rank } = pr.ranked(), f = above.get(p.i), r = rank.get(p.i);
      const scale = Math.min(1, pr.size / 150);   // small pools (500 HR club) still have deep answers
      let t = 0;
      while (t < CUTS.length && f >= CUTS[t] && r >= Math.max(t + 1, Math.ceil(RANKS[t] * scale))) t++;
      return t;
    }

    // ---- answering ----
    // Names forgive accents, punctuation, Jr., given names ("Henry Aaron"), last names alone
    // (the most famous fit), and small typos.
    function answer(pr, raw) {
      const toks = typed(raw);
      if (!toks.length) return { ok: false, why: 'Type a player.' };
      if (toks.length > 5) return { ok: false, why: 'Just one player.' };
      const x = toks.join('');
      const fits = list => list.filter(p => pr.set.has(p.i));
      const done = (p, corrected) => ({ ok: true, player: p, answer: p.name, corrected, tier: tierOf(pr, p), size: pr.size });

      if (nick.has(x)) {
        const p = players[nick.get(x)];
        return pr.set.has(p.i) ? done(p, true) : { ok: false, why: `${p.name} doesn't fit this one.` };
      }
      const full = byFull.get(x) || [];
      if (full.length) {
        const f = fits(full);
        if (f.length) return done(famous(f), false);
        if (toks.length > 1) return { ok: false, why: `${famous(full).name} doesn't fit this one.` };
      }
      if (toks.length === 1) {
        const f = fits(byLast.get(x) || []);
        if (f.length) return done(famous(f), f.length > 1);
      }
      // typos: whole name, or the last name alone
      const tol = x.length >= 9 ? 2 : x.length >= 5 ? 1 : 0;
      if (tol) {
        let best = null;
        for (const i of pr.ids) {
          const p = players[i];
          const keys = toks.length === 1 ? [p.lastKey] : p.fulls;
          for (const k of keys) {
            if (Math.abs(k.length - x.length) > tol || k[0] !== x[0]) continue;
            const d = dist(x, k, tol);
            if (d <= tol && (!best || d < best.d || (d === best.d && p.fame > best.p.fame))) best = { d, p };
          }
        }
        if (best) return done(best.p, true);
      }
      if (toks.length === 1 && byLast.has(x)) return { ok: false, why: `No ${famous(byLast.get(x)).last} fits this one.` };
      return { ok: false, why: 'No player by that name fits.' };
    }

    function summary(pr) {
      const { list, above } = pr.ranked();
      const r = rng(pr.id);
      const deep = list.filter(p => { const f = above.get(p.i); return f >= 0.9 && f < 0.975; });
      return {
        common: list.slice(0, 3).map(p => ({ label: p.name, c: TIERS[0].name })),
        rare: shuffle(r, deep.length >= 3 ? deep : list.slice(Math.floor(list.length / 2))).slice(0, 3).map(p => ({ label: p.name, c: TIERS[tierOf(pr, p)].name })),
      };
    }

    // ---- prompt sets ----
    const families = [...new Set(prompts.map(p => p.family))];
    const inFamily = f => prompts.filter(p => p.family === f);
    function daily(dateKey) {
      const r = rng('moonshot:' + dateKey);
      return shuffle(r, families).slice(0, 7).map(f => pick(r, inFamily(f)));
    }
    function randomPrompt(lastIds) {
      let p;
      do p = pick(Math.random, inFamily(pick(Math.random, families))); while (lastIds.includes(p.id));
      return p;
    }

    return { players, prompts, daily, randomPrompt, answer, summary, tierOf };
  }

  root.Moonshot = { build, TIERS, CUTS };
})(typeof window !== 'undefined' ? window : globalThis);
