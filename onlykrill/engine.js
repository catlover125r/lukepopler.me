// Only Krill engine: prompt generation, answer matching, rarity scoring. No DOM.
(function (root) {
  const TIERS = [
    { name: 'Plankton', pts: 10, air: 4 },
    { name: 'Shrimp', pts: 20, air: 6 },
    { name: 'Jellyfish', pts: 35, air: 8 },
    { name: 'Squid', pts: 50, air: 10 },
    { name: 'Anglerfish', pts: 75, air: 13 },
    { name: 'One in a Krillion', pts: 100, air: 16 },
  ];

  const STOP = new Set(('a an and are as at be been but by can could did do does dont for from get got had has have he her him his how i if im in is it its ill ive just like me my no not of oh ok on or our out so that thats the their them then there they this to too u ur up us was we were what when where which who why will with would yea yeah yes you your youre all any am also than these those its into about been some one 1 2 3 4 5 6 7 8 9 0 lol because even wait then there should would could think know want need make made said says going gonna come came take back over only just really very much more most other after before again still something anything nothing someone anyone everyone people thing things time today tomorrow tonight good well right sure okay how why who whats hes shes theyre were dont didnt doesnt cant wont isnt im ill id youll thats theres heres lets also too yeah yep nah idk wanna gotta').split(' '));

  const LETTERS = 'abcdefghijklmnoprstw'.split('');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const norm = s => s.toLowerCase().replace(/[’'‘`]/g, '');
  const stripLinks = s => s.replace(/https?:\/\/\S+|www\.\S+|\S+\.(com|org|net|io|co)\S*/gi, ' ');
  const tokens = s => norm(stripLinks(s)).match(/[a-z0-9]+/g) || [];
  const capsWords = s => new Set((stripLinks(s).replace(/[’'‘`]/g, '').match(/\b[A-Z]{3,}\b/g) || []).map(w => w.toLowerCase()));
  const first = n => n.split(' ')[0];
  const squash = w => w.replace(/(.)\1+/g, '$1');

  function rng(seed) {
    let h = 1779033703 ^ seed.length;
    for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
  function shuffle(r, arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // Forms of a word that count as the same answer: plurals, -ing/-ed, dropped g ("goin").
  function forms(w) {
    const f = new Set([w, w + 's', w + 'es']);
    const add = x => { if (x.length >= 2) f.add(x); };
    if (w.length > 3 && w.endsWith('s')) add(w.slice(0, -1));
    if (w.length > 4 && w.endsWith('es')) add(w.slice(0, -2));
    if (w.length > 4 && w.endsWith('ies')) add(w.slice(0, -3) + 'y');
    if (w.length > 2 && w.endsWith('y')) add(w.slice(0, -1) + 'ies');
    add(w + 'ing'); add(w + 'ed');
    if (w.endsWith('e')) { if (w.length >= 4) add(w + 'd'); add(w.slice(0, -1) + 'ing'); add(w.slice(0, -1) + 'in'); }
    if (w.length > 5 && w.endsWith('ing')) { add(w.slice(0, -3)); add(w.slice(0, -3) + 'e'); add(w.slice(0, -1)); }
    if (w.length > 4 && w.endsWith('in')) add(w + 'g');
    if (w.length > 5 && w.endsWith('ed')) { add(w.slice(0, -2)); add(w.slice(0, -1)); }
    return f;
  }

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

  // Word answers: rarity is the answer's rate in the pool, with floors so anything
  // said only a handful of times is always rare.
  function wordTier(c, poolSize) {
    const rate = c / poolSize;
    let tier = rate >= 0.01 ? 0 : rate >= 0.0035 ? 1 : rate >= 0.0012 ? 2 : rate >= 0.0003 ? 3 : 4;
    if (c <= 5) tier = Math.max(tier, 3);
    if (c <= 2) tier = Math.max(tier, 4);
    if (c === 1) tier = 5;
    return tier;
  }

  function build(data) {
    const people = data.people;
    const major = data.major;                       // people[0..major) get prompts of their own
    const epoch = new Date(data.epoch).getTime();
    const msgs = data.msgs.map(([t, f, x, ph, r], i) => ({ i, t: new Date(epoch + t * 60000), f, x, ph, r, tok: tokens(x), caps: capsWords(x) }));
    const texted = msgs.filter(m => m.tok.length);
    const players = [...Array(major).keys()];
    const firsts = people.map(first);
    const short = p => firsts.slice(0, major).filter(n => n === firsts[p]).length > 1 && people[p].includes(' ') ? `${firsts[p]} ${people[p].split(' ')[1][0]}.` : firsts[p];

    // word -> messages containing it (each message once)
    const index = new Map();
    for (const m of texted) for (const w of new Set(m.tok)) { let a = index.get(w); if (!a) index.set(w, a = []); a.push(m); }
    const globalCounts = new Map([...index].map(([w, a]) => [w, a.length]));
    const bySquash = new Map(), byFirst = new Map();
    for (const w of index.keys()) {
      const s = squash(w);
      if (!bySquash.has(s)) bySquash.set(s, []); bySquash.get(s).push(w);
      if (!byFirst.has(w[0])) byFirst.set(w[0], []); byFirst.get(w[0]).push(w);
    }

    function wordCounts(pool, keep) {
      const c = new Map();
      for (const m of pool) for (const w of new Set(m.tok)) if (!keep || keep(w)) c.set(w, (c.get(w) || 0) + 1);
      return c;
    }
    const byPerson = people.map(() => []);
    for (const m of texted) byPerson[m.f].push(m);
    const personCounts = [];
    const countsFor = p => personCounts[p] || (personCounts[p] = wordCounts(byPerson[p]));

    // counts are computed lazily; with ~50k messages building them all up front is slow
    function wordPrompt(id, text, filter, size, makeCounts, rule) {
      let counts = null;
      return { id, text, filter, size, rule: rule || {}, get counts() { return counts || (counts = makeCounts()); } };
    }
    function poolPrompt(id, text, pool, rule) {
      const ids = new Set(pool.map(m => m.i));
      return wordPrompt(id, text, m => ids.has(m.i), pool.length, () => wordCounts(pool), rule);
    }

    const all = [];
    const add = p => { if (p.size >= 150) all.push(p); };
    const filtered = keep => () => new Map([...globalCounts].filter(([w]) => keep(w)));

    add(wordPrompt('any', 'Name any word that has been texted in Only Friends.', () => true, texted.length, () => globalCounts));
    for (const p of players)
      add(wordPrompt('by:' + p, `Name a word <b>${people[p]}</b> has texted.`, m => m.f === p, byPerson[p].length, () => countsFor(p)));
    for (const L of LETTERS)
      add(wordPrompt('letter:' + L, `Name a word starting with <b>${L.toUpperCase()}</b> that someone texted.`, () => true, texted.length, filtered(w => w[0] === L), { letter: L }));
    add(wordPrompt('long', 'Name a word with <b>9+ letters</b> that someone texted.', () => true, texted.length, filtered(w => w.length >= 9 && /[a-z]/.test(w)), { minLen: 9 }));
    const tapped = (type, by) => texted.filter(m => m.r.some(r => r[0] === type && (by == null || r[1] === by)));
    add(poolPrompt('loved', 'Name a word from a text that got a <b>heart</b>.', tapped('L')));
    add(poolPrompt('laughed', 'Name a word from a text that got a <b>laugh</b>.', tapped('H')));
    add(poolPrompt('disliked', 'Name a word from a text that got a <b>thumbs down</b>.', tapped('D')));
    add(poolPrompt('photo', 'Name a word sent as a <b>photo caption</b>.', texted.filter(m => m.ph)));
    add(poolPrompt('late', 'Name a word texted between <b>1 and 5 AM</b>.', texted.filter(m => m.t.getHours() >= 1 && m.t.getHours() < 5)));
    add(poolPrompt('question', 'Name a word from a text that asked a <b>question</b>.', texted.filter(m => /\?\s*$/.test(m.x))));
    const capsPool = texted.filter(m => m.caps.size);
    add(wordPrompt('caps', 'Name a word someone texted in <b>ALL CAPS</b>.', m => m.caps.size > 0, capsPool.length, () => {
      const c = new Map();
      for (const m of capsPool) for (const w of m.caps) c.set(w, (c.get(w) || 0) + 1);
      return c;
    }, { caps: true }));
    const byMonth = new Map(), byYear = new Map();
    for (const m of texted) {
      const k = m.t.getFullYear() * 12 + m.t.getMonth(), y = m.t.getFullYear();
      if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(m);
      if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(m);
    }
    for (const [k, pool] of byMonth) if (pool.length >= 400) add(poolPrompt('month:' + k, `Name a word texted in <b>${MONTHS[k % 12]} ${Math.floor(k / 12)}</b>.`, pool));
    for (const [y, pool] of byYear) if (pool.length >= 2000) add(poolPrompt('year:' + y, `Name a word texted in <b>${y}</b>.`, pool));
    const regulars = players.filter(p => byPerson[p].length >= 800);
    for (let a = 0; a < regulars.length; a++) for (let b = a + 1; b < regulars.length; b++) {
      const A = regulars[a], B = regulars[b];
      add(wordPrompt(`both:${A}:${B}`, `Name a word both <b>${short(A)}</b> and <b>${short(B)}</b> have texted.`, m => m.f === A || m.f === B, byPerson[A].length + byPerson[B].length, () => {
        const cA = countsFor(A), cB = countsFor(B), c = new Map();
        for (const [w, n] of cA) if (cB.has(w)) c.set(w, n + cB.get(w));
        return c;
      }, { both: [A, B] }));
    }
    for (const p of players) {
      const nm = norm(firsts[p]);
      if (!['will', 'jay'].includes(nm) && firsts.slice(0, major).filter(n => n === firsts[p]).length === 1)
        add(poolPrompt('named:' + p, `Name a word from a text that mentions <b>${firsts[p]}</b>.`,
          [...new Set([nm, ...((data.nicknames || {})[people[p]] || [])].flatMap(n => index.get(n) || []))].filter(m => m.f !== p)));
      add(poolPrompt('heartedBy:' + p, `Name a word from a text <b>${short(p)}</b> hearted.`, tapped('L', p).filter(m => m.f !== p)));
    }

    // ---- answering ----
    // Matching is deliberately forgiving: word forms, stretched letters ("brooo"),
    // small typos, and phrases whose words show up in any order.
    function messagesWith(words) {
      const out = new Set();
      for (const w of words) for (const m of index.get(w) || []) out.add(m);
      return out;
    }
    function inPool(pr, ms, words) {
      return [...ms].filter(m => pr.filter(m) && (!pr.rule.caps || [...words].some(w => m.caps.has(w))));
    }
    // "brooooo" is a stretch of "bro": same letters, some runs pulled out to 3+.
    const runs = w => w.match(/(.)\1*/g);
    function stretchOf(base, y) {
      const a = runs(base), b = runs(y);
      return a.length === b.length && a.every((r, i) => r[0] === b[i][0] && (r.length === b[i].length || (b[i].length >= 3 && b[i].length > r.length)));
    }
    const family = w => (bySquash.get(squash(w)) || []);
    const withStretches = words => [...new Set(words.flatMap(x => family(x).filter(y => y === x || stretchOf(x, y))))];

    // Only names get spelling correction: group members, nicknames, and any word that
    // isn't regular English (places, teams, slang; tools/build.py decides). Regular words
    // have to be typed the way they were texted, so "nerd" never turns into "need".
    const members = new Set();
    for (const n of people) for (const part of norm(n).split(/\s+/)) if (part.length >= 3) members.add(part);
    for (const list of Object.values(data.nicknames || {})) for (const n of list) members.add(n);
    const names = new Set([...(data.names || []), ...members]);
    const isName = w => names.has(w);
    // Is y a believable misspelling of the typed w? Strict for short words so "tuf" doesn't become "tus".
    function typoOf(w, y) {
      if (!isName(y)) return false;
      const member = members.has(y);
      if (w.length < (member ? 4 : 5)) return false;
      return member || w[w.length - 1] === y[y.length - 1];
    }

    // Every spelling we'd accept for one typed word, best guess first. Regular words
    // must be spelled exactly as texted (case and apostrophes aside). Names also accept
    // other forms ("lakers"), stretched letters ("kevinnn"), and small typos.
    function readings(w, okWord) {
      const out = [];
      const nameForms = y => withStretches([...forms(y)].filter(x => index.has(x) && isName(x))).filter(okWord);
      if (index.has(w) && okWord(w)) out.push({ label: w, words: isName(w) ? [...new Set([w, ...nameForms(w)])] : [w] });
      const formOf = [...forms(w)].filter(x => x !== w && index.has(x) && isName(x) && okWord(x)).sort((a, b) => globalCounts.get(b) - globalCounts.get(a));
      for (const y of formOf) out.push({ label: y, words: nameForms(y), corrected: true });
      const stretched = family(w).filter(y => y !== w && typoOf(w, y)).sort((a, b) => globalCounts.get(b) - globalCounts.get(a));
      for (const y of stretched) { const k = nameForms(y); if (k.length) out.push({ label: y, words: k, corrected: true }); }
      const tol = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0;
      if (tol) {
        const near = [];
        for (const y of byFirst.get(w[0]) || []) {
          if (Math.abs(y.length - w.length) > tol || !typoOf(w, y)) continue;
          const d = dist(w, y, tol);
          if (d <= tol && d > 0) near.push([d, y]);
        }
        near.sort((a, b) => a[0] - b[0] || globalCounts.get(b[1]) - globalCounts.get(a[1]));
        for (const [, y] of near.slice(0, 8)) { const k = nameForms(y); if (k.length) out.push({ label: y, words: k, corrected: true }); }
      }
      return out;
    }

    function matchSingle(pr, w, okWord) {
      for (const rd of readings(w, okWord)) {
        const hit = inPool(pr, messagesWith(rd.words), rd.words);
        if (hit.length) return { msgs: hit, label: rd.label, words: rd.words, corrected: rd.corrected };
      }
      return null;
    }

    function matchPhrase(pr, seq) {
      const sets = seq.map(t => { const r = readings(t, () => true)[0]; return r ? { label: r.label, words: new Set(r.words), corrected: r.corrected } : null; });
      if (sets.some(s => !s)) return null;
      const allWords = new Set(sets.flatMap(s => [...s.words]));
      const label = sets.map(s => s.label).join(' ');
      const corrected = sets.some(s => s.corrected);
      const start = inPool(pr, messagesWith(sets[0].words), allWords);
      const inOrder = start.filter(m => {
        outer: for (let i = 0; i + sets.length <= m.tok.length; i++) {
          for (let j = 0; j < sets.length; j++) if (!sets[j].words.has(m.tok[i + j])) continue outer;
          return true;
        }
        return false;
      });
      if (inOrder.length) return { msgs: inOrder, label, words: allWords, corrected };
      const anyOrder = start.filter(m => sets.every(s => m.tok.some(t => s.words.has(t))));
      if (anyOrder.length) return { msgs: anyOrder, label, words: allWords, corrected };
      return null;
    }

    function answerWord(pr, raw) {
      let seq = tokens(raw);
      if (!seq.length) return { ok: false, why: 'Type a word.' };
      if (seq.length > 5) return { ok: false, why: 'Keep it to a word or short phrase.' };
      const r = pr.rule;
      if (r.letter && seq[0][0] !== r.letter) return { ok: false, why: `Has to start with ${r.letter.toUpperCase()}.` };
      if ((r.minLen || r.caps) && seq.length > 1) return { ok: false, why: 'Just one word for this one.' };
      if (r.minLen && seq[0].length < r.minLen - 1) return { ok: false, why: `Needs ${r.minLen}+ letters.` };
      const okWord = w => (!r.letter || w[0] === r.letter) && (!r.minLen || w.length >= r.minLen);
      let hit = seq.length === 1 ? matchSingle(pr, seq[0], okWord) : matchPhrase(pr, seq);
      if (!hit && seq.length > 1) {
        const core = seq.filter(t => !STOP.has(t));
        if (core.length && core.length < seq.length) hit = core.length === 1 ? matchSingle(pr, core[0], okWord) : matchPhrase(pr, core);
      }
      if (hit && r.both) {
        const [A, B] = r.both;
        if (!hit.msgs.some(m => m.f === A) || !hit.msgs.some(m => m.f === B)) return { ok: false, why: 'Only one of them has said that.' };
      }
      if (!hit) return { ok: false, why: 'Never texted. Try again.' };
      const c = hit.msgs.length;
      return { ok: true, answer: hit.label, corrected: hit.corrected, words: [...hit.words], count: c, tier: wordTier(c, pr.size), example: hit.msgs[Math.floor(Math.random() * c)] };
    }

    function summary(pr) {
      const entries = [...pr.counts.entries()].sort((a, b) => b[1] - a[1]);
      const interesting = entries.filter(([w]) => !STOP.has(w) && !/^\d+$/.test(w) && w.length >= 2);
      const singles = interesting.filter(([w, c]) => c === 1 && w.length >= 4);
      const r = rng(pr.id);
      return { common: interesting.slice(0, 3).map(([w, c]) => ({ label: w, c })), rare: shuffle(r, singles).slice(0, 3).map(([w, c]) => ({ label: w, c })) };
    }

    // ---- prompt sets ----
    const familyOf = id => id.split(':')[0];
    const families = [...new Set(all.map(p => familyOf(p.id)))];
    function daily(dateKey) {
      const r = rng('only-krill:' + dateKey);
      return shuffle(r, families).slice(0, 7).map(f => pick(r, all.filter(p => familyOf(p.id) === f)));
    }
    function randomPrompt(lastIds) {
      let p;
      do { const f = pick(Math.random, families); p = pick(Math.random, all.filter(q => familyOf(q.id) === f)); } while (lastIds.includes(p.id));
      return p;
    }

    return { people, msgs, prompts: all, daily, randomPrompt, answerWord, summary, wordTier, isName };
  }

  root.OnlyKrill = { build, TIERS, STOP };
})(typeof window !== 'undefined' ? window : globalThis);
