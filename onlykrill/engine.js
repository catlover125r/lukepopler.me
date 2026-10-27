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
  const tokens = s => norm(s).replace(/https?:\/\/\S+|www\.\S+|\S+\.(com|org|net|io|co)\S*/g, ' ').match(/[a-z0-9]+/g) || [];
  const first = n => n.split(' ')[0];

  function rng(seed) {
    let h = 1779033703 ^ seed.length;
    for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
  function shuffle(r, arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // Plural / suffix variants so "trades" matches "trade" and vice versa.
  function variants(w) {
    const v = new Set([w, w + 's', w + 'es']);
    if (w.length > 3 && w.endsWith('s')) v.add(w.slice(0, -1));
    if (w.length > 4 && w.endsWith('es')) v.add(w.slice(0, -2));
    if (w.length > 4 && w.endsWith('ies')) v.add(w.slice(0, -3) + 'y');
    if (w.length > 2 && w.endsWith('y')) v.add(w.slice(0, -1) + 'ies');
    return v;
  }

  function containsSeq(tok, seq) {
    const last = seq.length - 1, vs = variants(seq[last]);
    outer: for (let i = 0; i + seq.length <= tok.length; i++) {
      for (let j = 0; j < last; j++) if (tok[i + j] !== seq[j]) continue outer;
      if (vs.has(tok[i + last])) return true;
    }
    return false;
  }

  // Rarity: share of all answer "mass" held by answers more common than this one.
  function tierFor(c, counts) {
    let total = 0, above = 0;
    for (const n of counts) { total += n; if (n > c) above += n; }
    const m = total ? above / total : 1;
    if (c === 1) return m >= 0.5 ? 5 : 4;
    if (m >= 0.75) return 4;
    if (m >= 0.55) return 3;
    if (m >= 0.35) return 2;
    if (m >= 0.15) return 1;
    return 0;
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
    const major = data.major;                       // people[0..major) are answer choices
    const epoch = new Date(data.epoch).getTime();
    const msgs = data.msgs.map(([t, f, x, ph, r], i) => ({ i, t: new Date(epoch + t * 60000), f, x, ph, r, tok: tokens(x) }));
    const texted = msgs.filter(m => m.tok.length);
    const players = [...Array(major).keys()];
    const firsts = people.map(first);
    const short = p => firsts.slice(0, major).filter(n => n === firsts[p]).length > 1 && people[p].includes(' ') ? `${firsts[p]} ${people[p].split(' ')[1][0]}.` : firsts[p];

    // word -> messages containing it (each message once)
    const index = new Map();
    for (const m of texted) for (const w of new Set(m.tok)) { let a = index.get(w); if (!a) index.set(w, a = []); a.push(m); }
    const globalCounts = new Map([...index].map(([w, a]) => [w, a.length]));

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
      return { id, kind: 'word', text, filter, size, rule, get counts() { return counts || (counts = makeCounts()); } };
    }
    function poolPrompt(id, text, pool, rule) {
      const ids = new Set(pool.map(m => m.i));
      return wordPrompt(id, text, m => ids.has(m.i), pool.length, () => wordCounts(pool), rule);
    }

    function personPrompt(id, text, hits) {
      // hits: array of [personIndex, message] pairs
      const counts = new Map();
      const examples = new Map();
      for (const [p, m] of hits) {
        if (p >= major) continue;
        counts.set(p, (counts.get(p) || 0) + 1);
        if (!examples.has(p)) examples.set(p, []);
        examples.get(p).push(m);
      }
      return { id, kind: 'person', text, counts, examples };
    }

    const all = [];
    const sum = map => [...map.values()].reduce((a, b) => a + b, 0);
    const add = p => { if (p.kind === 'word' ? p.size >= 150 : p.counts.size >= 4 && sum(p.counts) >= 12) all.push(p); };
    const filtered = keep => () => new Map([...globalCounts].filter(([w]) => keep(w)));

    add(wordPrompt('any', 'Name any word that has been texted in Only Friends.', () => true, texted.length, () => globalCounts));
    for (const p of players)
      add(wordPrompt('by:' + p, `Name a word <b>${people[p]}</b> has texted.`, m => m.f === p, byPerson[p].length, () => countsFor(p)));
    for (const L of LETTERS)
      add(wordPrompt('letter:' + L, `Name a word starting with <b>${L.toUpperCase()}</b> that someone texted.`, () => true, texted.length, filtered(w => w[0] === L), { letter: L }));
    add(wordPrompt('long', 'Name a word with <b>9+ letters</b> that someone texted.', () => true, texted.length, filtered(w => w.length >= 9 && /[a-z]/.test(w)), { minLen: 9 }));
    const tapped = type => texted.filter(m => m.r.some(r => r[0] === type));
    add(poolPrompt('loved', 'Name a word from a text that got a <b>heart</b>.', tapped('L')));
    add(poolPrompt('laughed', 'Name a word from a text that got a <b>laugh</b>.', tapped('H')));
    add(poolPrompt('disliked', 'Name a word from a text that got a <b>thumbs down</b>.', tapped('D')));
    add(poolPrompt('photo', 'Name a word sent as a <b>photo caption</b>.', texted.filter(m => m.ph)));
    add(poolPrompt('late', 'Name a word texted between <b>1 and 5 AM</b>.', texted.filter(m => m.t.getHours() >= 1 && m.t.getHours() < 5)));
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

    const names = new Set(firsts.slice(0, major).map(norm));
    const NOPROMPT = new Set(['kys', 'gay', 'img', 'jpeg', 'heic', 'png']);
    const sayable = [...globalCounts].filter(([w, c]) => c >= 40 && !STOP.has(w) && !NOPROMPT.has(w) && !names.has(w) && w.length >= 3 && !/^\d+$/.test(w));
    for (const [w] of sayable) {
      const hits = index.get(w).map(m => [m.f, m]);
      const per = new Map(); for (const [f] of hits) per.set(f, (per.get(f) || 0) + 1);
      // only words someone is known for: one person owns a real share of them
      if (per.size >= 6 && Math.max(...per.values()) / hits.length >= 0.22) add(personPrompt('said:' + w, `Who has texted the word <b>“${w}”</b>?`, hits));
    }
    const reacted = people.map(() => []), hearted = people.map(() => []);
    for (const m of msgs) for (const [type, by] of m.r) {
      if (by !== m.f) reacted[m.f].push([by, m]);
      if (type === 'L' && by !== m.f) hearted[by].push([m.f, m]);
    }
    for (const p of players) {
      const nm = norm(firsts[p]);
      if (!['will', 'jay'].includes(nm) && firsts.slice(0, major).filter(n => n === firsts[p]).length === 1)
        add(personPrompt('named:' + p, `Who has mentioned <b>${firsts[p]}</b> by name?`, (index.get(nm) || []).filter(m => m.f !== p).map(m => [m.f, m])));
      add(personPrompt('reactedTo:' + p, `Who has reacted to one of <b>${short(p)}</b>'s texts?`, reacted[p]));
      add(personPrompt('heartedBy:' + p, `Whose texts has <b>${short(p)}</b> hearted?`, hearted[p]));
    }
    const sent = pred => msgs.filter(pred).map(m => [m.f, m]);
    add(personPrompt('photos', 'Who has sent a <b>photo</b> in the chat?', sent(m => m.ph)));
    add(personPrompt('gotDisliked', 'Whose text got a <b>thumbs down</b>?', sent(m => m.r.some(r => r[0] === 'D'))));
    add(personPrompt('gotLoved', 'Whose texts got <b>hearts</b>?', sent(m => m.r.some(r => r[0] === 'L'))));
    add(personPrompt('gotLaughed', 'Whose texts got <b>laughed at</b>?', sent(m => m.r.some(r => r[0] === 'H'))));
    add(personPrompt('lateNight', 'Who has texted between <b>1 and 5 AM</b>?', sent(m => m.tok.length && m.t.getHours() >= 1 && m.t.getHours() < 5)));

    // ---- answering ----
    function answerWord(pr, raw) {
      const seq = tokens(raw);
      if (!seq.length) return { ok: false, why: 'Type a word.' };
      if (seq.length > 4) return { ok: false, why: 'Keep it to a word or short phrase.' };
      if (seq.length === 1 && seq[0].length < 2) return { ok: false, why: 'Too short.' };
      const r = pr.rule || {};
      if (r.letter && seq[0][0] !== r.letter) return { ok: false, why: `Has to start with ${r.letter.toUpperCase()}.` };
      if (r.minLen && (seq.length > 1 || seq[0].length < r.minLen)) return { ok: false, why: `Needs ${r.minLen}+ letters.` };
      const firstWords = seq.length === 1 ? variants(seq[0]) : [seq[0]];
      const candidates = new Set();
      for (const w of firstWords) for (const m of index.get(w) || []) candidates.add(m);
      const pool = [...candidates].filter(m => pr.filter(m) && containsSeq(m.tok, seq));
      if (r.both) {
        const [A, B] = r.both;
        if (!pool.some(m => m.f === A) || !pool.some(m => m.f === B)) return { ok: false, why: pool.length ? 'Only one of them has said that.' : 'Nobody here has said that.' };
      }
      if (!pool.length) return { ok: false, why: 'Never texted. Try again.' };
      const c = pool.length;
      const tier = wordTier(c, pr.size);
      return { ok: true, answer: seq.join(' '), seq, count: c, tier, example: pool[Math.floor(Math.random() * pool.length)] };
    }

    function answerPerson(pr, p) {
      const c = pr.counts.get(p) || 0;
      if (!c) return { ok: false, why: `Not ${short(p)}.` };
      const ex = pr.examples.get(p);
      return { ok: true, answer: people[p], person: p, count: c, tier: tierFor(c, pr.counts.values()), example: ex[Math.floor(Math.random() * ex.length)] };
    }

    function summary(pr) {
      const entries = [...pr.counts.entries()].sort((a, b) => b[1] - a[1]);
      if (pr.kind === 'person') return { common: entries.slice(0, 3).map(([p, c]) => ({ label: short(p), c })), rare: entries.slice(3).slice(-3).reverse().map(([p, c]) => ({ label: short(p), c })) };
      const interesting = entries.filter(([w]) => !STOP.has(w) && !/^\d+$/.test(w) && w.length >= 2);
      const singles = interesting.filter(([w, c]) => c === 1 && w.length >= 4);
      const r = rng(pr.id);
      return { common: interesting.slice(0, 3).map(([w, c]) => ({ label: w, c })), rare: shuffle(r, singles).slice(0, 3).map(([w, c]) => ({ label: w, c })) };
    }

    // ---- prompt sets ----
    const family = id => id.split(':')[0];
    function daily(dateKey) {
      const r = rng('only-krill:' + dateKey);
      const words = shuffle(r, all.filter(p => p.kind === 'word'));
      const persons = shuffle(r, all.filter(p => p.kind === 'person'));
      const chosen = [], used = new Set();
      const take = (list, n) => { for (const p of list) { if (n <= 0) break; if (used.has(family(p.id))) continue; used.add(family(p.id)); chosen.push(p); n--; } };
      take(words, 4);
      take(persons, 3);
      return shuffle(r, chosen);
    }
    const families = [...new Set(all.map(p => family(p.id)))];
    function randomPrompt(lastIds) {
      let p;
      do { const f = pick(Math.random, families); p = pick(Math.random, all.filter(q => family(q.id) === f)); } while (lastIds.includes(p.id));
      return p;
    }

    return { people, major, short, msgs, prompts: all, daily, randomPrompt, answerWord, answerPerson, summary, first, tierFor, wordTier };
  }

  root.OnlyKrill = { build, TIERS, STOP };
})(typeof window !== 'undefined' ? window : globalThis);
